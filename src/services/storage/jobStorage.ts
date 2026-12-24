import { dataClient } from '../../lib/data-client';
import { Vault, getUserId } from './storageCore';
import { STORAGE_KEYS } from '../../constants';
import { OperationQueue, withTimeout } from '../../utils/promiseUtils';
import { mergeJob, sameValue } from './jobMerge';
import { fromCloudAnalysis, toCloudAnalysis } from './tailoredText';
import type { JobAnalysis, SavedJob } from '../../types';

/**
 * `_unsavedFrom` is the job before edits the database hasn't confirmed yet, so they can be put
 * onto whatever is stored by then. Null means nothing is waiting; missing means the entry is
 * older than this field.
 */
type LocalJob = SavedJob & { _synced?: boolean; _unsavedFrom?: SavedJob | null };

const withoutBase = (job: LocalJob): SavedJob => {
    const rest = { ...job };
    delete rest._unsavedFrom;
    return rest;
};

/**
 * Each job as the screens last got or saved it, so a save can tell what this tab changed.
 * Keyed by version too: a copy loaded later must not stand in for the one on screen.
 */
const lastSeen = new Map<string, SavedJob>();
const versionKey = (job: SavedJob) => `${job.id}:${job.updatedAt}`;

/** One database write at a time, so quick saves land in order. Never enqueue from inside a task: it would wait for itself. */
const cloudQueue = new OperationQueue();
const MAX_ATTEMPTS = 3;

/** Jobs the browser had no room for. This tab still needs them, and edits in them may not be sent yet. */
let leftOut = new Map<string, LocalJob>();
const localQueue = new OperationQueue();

/** Deleted in this tab, so that work finishing later doesn't bring them back. */
const deleted = new Set<string>();

const isUnsaved = (job: LocalJob) => Boolean(job._unsavedFrom) || !job._synced;

const withLeftOut = (stored?: LocalJob[] | null): LocalJob[] => {
    const jobs = (stored || []).map(job => {
        const mine = leftOut.get(job.id);
        return mine && (mine.updatedAt || 0) > (job.updatedAt || 0) ? mine : job;
    });
    const ids = new Set(jobs.map(job => job.id));
    return [...jobs, ...[...leftOut.values()].filter(job => !ids.has(job.id))];
};

/** Everything not in the database yet, then as many others as `room` allows: those with something only this browser has, then the newest. */
const fit = (jobs: LocalJob[], room: number): LocalJob[] => {
    if (room >= jobs.length) return jobs;
    const onlyHere = (job: LocalJob) => Number(Boolean(job.contextNotes || job.tailoredSummary || job.tailoredResumes));
    const others = jobs.filter(job => !isUnsaved(job))
        .sort((a, b) => onlyHere(b) - onlyHere(a) || b.dateAdded - a.dateAdded);
    const kept = new Set(others.slice(0, room));
    return jobs.filter(job => isUnsaved(job) || kept.has(job));
};

const readLocal = async (): Promise<LocalJob[]> =>
    withLeftOut(await Vault.getSecure<LocalJob[]>(STORAGE_KEYS.JOBS_HISTORY).catch(() => undefined));

/** Changes this browser's list. When it no longer fits, fewer jobs are stored and this tab remembers the rest. */
const changeLocal = (change: (current: LocalJob[]) => LocalJob[]): Promise<LocalJob[]> => localQueue.enqueue(async () => {
    let room = Infinity;
    for (;;) {
        const result: { jobs?: LocalJob[] } = {};
        try {
            const stored = await Vault.modifySecure<LocalJob[]>(STORAGE_KEYS.JOBS_HISTORY, current => {
                result.jobs = change(withLeftOut(current));
                return fit(result.jobs, room);
            });
            const ids = new Set(stored.map(job => job.id));
            const jobs = result.jobs ?? stored;
            leftOut = new Map(jobs.filter(job => !ids.has(job.id)).map(job => [job.id, job]));
            return jobs;
        } catch (err) {
            if (result.jobs && room > 0) {
                room = Math.floor(Math.min(room, result.jobs.length) / 2);
                continue;
            }
            console.error('[JobStorage] This browser could not store any jobs:', err);
            const jobs = result.jobs ?? change(withLeftOut());
            leftOut = new Map(jobs.map(job => [job.id, job]));
            return jobs;
        }
    }
});

interface JobRow {
    id: string;
    company: string;
    job_title?: string;
    position?: string;
    location?: string;
    original_text?: string;
    description?: string;
    url?: string | null;
    fit_score?: number;
    status?: string;
    date_added?: string;
    created_at?: string;
    updated_at?: string | null;
    resume_id: string;
    cover_letter?: string;
    cover_letter_critique?: SavedJob['coverLetterCritique'];
    analysis?: JobAnalysis | null;
}

const fromRow = (row: JobRow, local?: SavedJob): SavedJob => ({
    id: row.id,
    company: row.company,
    position: row.job_title || row.position || 'Untitled Role',
    location: row.location,
    description: row.original_text || row.description || '',
    url: row.url ?? undefined,
    fitScore: row.fit_score,
    status: row.status as SavedJob['status'],
    dateAdded: new Date(row.date_added || row.created_at || Date.now()).getTime(),
    updatedAt: new Date(row.updated_at || row.date_added || row.created_at || Date.now()).getTime(),
    resumeId: row.resume_id,
    coverLetter: row.cover_letter,
    coverLetterCritique: row.cover_letter_critique,
    ...fromCloudAnalysis(row.analysis, local),
});

const toRow = (job: SavedJob) => ({
    job_title: job.analysis?.distilledJob?.roleTitle || job.position,
    company: job.analysis?.distilledJob?.companyName || job.company,
    original_text: job.description,
    location: job.analysis?.distilledJob?.location || job.location,
    url: job.url,
    status: job.status || 'saved',
    analysis: toCloudAnalysis(job),
    canonical_role: job.analysis?.distilledJob?.canonicalTitle,
    resume_id: job.resumeId,
    cover_letter: job.coverLetter,
    cover_letter_critique: job.coverLetterCritique,
    fit_score: job.analysis?.compatibilityScore ?? job.fitScore,
});

/**
 * Sends a job's waiting edits. Claude saves to the same row, so this reads it first, changes only
 * what was edited, and starts over if the row changed in between.
 */
const pushJob = async (userId: string, fallback: LocalJob): Promise<void> => {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const local = (await readLocal()).find(j => j.id === fallback.id) ?? fallback;
        const base = local._unsavedFrom;
        if (!base) return;

        const { data: row, error: readError } = await withTimeout(
            dataClient.from('jobs').select('*').eq('id', local.id).eq('user_id', userId).maybeSingle()
        );
        if (readError) throw readError;
        // Not uploaded yet, or deleted elsewhere. The edits stay here in case it is uploaded.
        if (!row) return;

        const edited = withoutBase(local);
        const merged = { ...edited, ...mergeJob(fromRow(row, edited), base, edited) };
        const changes = Object.fromEntries(Object.entries(toRow(merged))
            .filter(([column, value]) => !sameValue(value, (row as Record<string, unknown>)[column]))
            .map(([column, value]) => [column, value ?? null]));
        const updatedAt = new Date().toISOString();
        const update = dataClient.from('jobs').update({ ...changes, updated_at: updatedAt }).eq('id', local.id).eq('user_id', userId);
        // The exact stored text: a Date would drop the microseconds and never match.
        const { data: written, error } = await withTimeout(
            (row.updated_at ? update.eq('updated_at', row.updated_at) : update.is('updated_at', null)).select('id')
        );
        if (error) throw error;
        if (!written?.length) continue;

        await changeLocal(current => current.map(j => {
            if (j.id !== local.id) return j;
            if (j.updatedAt === local.updatedAt) return { ...merged, updatedAt: new Date(updatedAt).getTime(), _unsavedFrom: null };
            // Edited again meanwhile: only the later edit is still waiting.
            return { ...mergeJob(merged, edited, withoutBase(j)), updatedAt: j.updatedAt, _unsavedFrom: merged };
        }));
        return;
    }
    throw new Error('The job kept changing elsewhere; its edits are kept in this browser until the next save or load.');
};

/** A job as loaded from the database, with any edits this browser still has to send. */
const mergeLoaded = (fromCloud: SavedJob, local?: LocalJob): LocalJob => {
    if (!local) return { ...fromCloud, _unsavedFrom: null };
    // The database has no column for notes.
    const cloudJob = { ...fromCloud, contextNotes: local.contextNotes };
    if (local._unsavedFrom) {
        const edited = withoutBase(local);
        return { ...edited, ...mergeJob(cloudJob, local._unsavedFrom, edited), updatedAt: local.updatedAt, _unsavedFrom: cloudJob };
    }
    // Entries from before `_unsavedFrom`: the newer copy wins (by >1s).
    const cloudTime = cloudJob.updatedAt || 0;
    const localTime = local.updatedAt || 0;
    if (local._unsavedFrom === undefined && localTime > cloudTime + 1000) return { ...local, _unsavedFrom: cloudJob };

    if (cloudTime > localTime + 1000) return { ...cloudJob, _unsavedFrom: null };
    // Close timestamps: fill in what the database is missing.
    const healed: SavedJob = {
        ...cloudJob,
        ...(!cloudJob.analysis && local.analysis && { analysis: local.analysis, status: local.status }),
        ...((cloudJob.description?.length ?? 0) < 50 && local.description?.length > 50 && { description: local.description }),
    };
    return { ...healed, _unsavedFrom: sameValue(healed, cloudJob) ? null : cloudJob };
};

const queuePush = (userId: string, job: LocalJob) => {
    cloudQueue.enqueue(() => pushJob(userId, job)).catch(err => console.error('Cloud Sync Error (Update Job):', err));
};

export const JobStorage = {
    async getJobs(): Promise<SavedJob[]> {
        const localResult = await Vault.getSecure<SavedJob[]>(STORAGE_KEYS.JOBS_HISTORY);
        
        // If undefined, decryption failed. We must NOT merge or overwrite because we'd lose the local history.
        if (localResult === undefined) {
             console.error("[JobStorage] Failed to decrypt local history. Aborting cloud sync to prevent data loss.");
             return [];
        }

        const localJobs: SavedJob[] = localResult || [];
        let jobs = localJobs;

        const userId = await getUserId();
        if (userId) {
            try {
                // Between writes, so an edit is either in what this reads or still waiting.
                jobs = await cloudQueue.enqueue(async (): Promise<LocalJob[]> => {
                    const { data, error } = await withTimeout(
                        dataClient
                            .from('jobs')
                            .select('*')
                            .eq('user_id', userId)
                            .order('date_added', { ascending: false })
                    );

                    if (error) {
                        if (error.code === 'PGRST204' || error.message?.includes('column')) {
                            console.warn("Cloud fetch partially failed due to schema mismatch. Using local data fallback.");
                        } else {
                            throw error;
                        }
                    }

                    if (data) {
                        // Merge into the list as it is now: a job may have been edited while this was loading.
                        return await changeLocal(latest => {
                            const cloudJobs = data.map((row): LocalJob => {
                                const local = latest.find(l => l.id === row.id);
                                const cloudJob = fromRow(row, local);
                                const merged = mergeLoaded(cloudJob, local);
                                return { ...merged, _synced: true };
                            });
                            const cloudIds = new Set(cloudJobs.map(j => j.id));
                            const unsyncedLocalJobs = latest.filter(l => !cloudIds.has(l.id) && !l._synced);
                            return [...cloudJobs, ...unsyncedLocalJobs].sort((a, b) => b.dateAdded - a.dateAdded);
                        });
                    }
                    return localJobs;
                });
                (jobs as LocalJob[]).filter(job => job._unsavedFrom).forEach(job => queuePush(userId, job));
            } catch (err) {
                console.warn("Exception during cloud job fetch:", err);
            }
        }
        const loaded = jobs.map(withoutBase);
        loaded.forEach(job => lastSeen.set(versionKey(job), job));
        return loaded;
    },

    async addJobs(jobs: SavedJob[]) {
        const localResult = await Vault.getSecure<SavedJob[]>(STORAGE_KEYS.JOBS_HISTORY);
        if (localResult === undefined) {
             console.error("[JobStorage] Decryption error. Aborting addJobs.");
             return [];
        }
        if (jobs.length === 0) return localResult || [];

        const localJobs: SavedJob[] = localResult || [];
        const updated = [...jobs, ...localJobs];
        await Vault.setSecure(STORAGE_KEYS.JOBS_HISTORY, updated);

        const userId = await getUserId();
        if (userId) {
            const payload = jobs.map(job => ({
                user_id: userId,
                id: job.id,
                job_title: job.analysis?.distilledJob?.roleTitle || job.position || 'Untitled Role',
                company: job.analysis?.distilledJob?.companyName || job.company || 'Unknown Company',
                original_text: job.description,
                url: job.url,
                analysis: toCloudAnalysis(job),
                canonical_role: job.analysis?.distilledJob?.canonicalTitle,
                status: job.status || 'saved',
                resume_id: job.resumeId,
                cover_letter: job.coverLetter,
                cover_letter_critique: job.coverLetterCritique,
                date_added: new Date(job.dateAdded).toISOString()
            }));

            const { error } = await dataClient.from('jobs').insert(payload);
            if (error) console.error("Cloud Sync Error (Add Jobs):", error);
        }
        return updated;
    },

    async addJob(job: SavedJob) {
        lastSeen.set(versionKey(job), job);
        const userId = await getUserId();
        
        // Use atomic modify to prevent race conditions during concurrent additions
        const updated = await changeLocal(current => [{ ...job, updatedAt: Date.now() }, ...current]);

        // Cloud sync happens in background after local persistence
        if (userId) {
            cloudQueue.enqueue(() => withTimeout(
                dataClient.from('jobs').insert({
                    user_id: userId,
                    id: job.id,
                    job_title: job.analysis?.distilledJob?.roleTitle || job.position || 'Untitled Role',
                    company: job.analysis?.distilledJob?.companyName || job.company || 'Unknown Company',
                    original_text: job.description,
                    location: job.analysis?.distilledJob?.location || job.location,
                    url: job.url,
                    analysis: toCloudAnalysis(job),
                    canonical_role: job.analysis?.distilledJob?.canonicalTitle,
                    status: (job.status === 'analyzing' || !job.status) ? 'saved' : job.status,
                    resume_id: job.resumeId,
                    cover_letter: job.coverLetter,
                    cover_letter_critique: job.coverLetterCritique,
                    fit_score: job.analysis?.compatibilityScore,
                    date_added: new Date(job.dateAdded).toISOString(),
                    updated_at: new Date(job.updatedAt || job.dateAdded).toISOString()
                })
            )).then(({ error }) => { if (error) throw error; })
                .catch(err => console.error('Cloud Sync Error (Add Job):', err));
        }

        return updated;
    },

    /**
     * Saves only the given fields onto the job as it is now. Use this when slow work
     * finishes, so edits made in the meantime aren't replaced by an older copy.
     */
    async patchJob(job: SavedJob, change: (current: SavedJob) => Partial<SavedJob>): Promise<SavedJob> {
        const current = withoutBase((await readLocal()).find(j => j.id === job.id) ?? job);
        const patched = { ...current, ...change(current) };
        await JobStorage.updateJob(patched, current);
        return patched;
    },

    /**
     * Saves what changed since this tab last loaded or saved the job (or since `base`), and keeps
     * everything changed elsewhere, such as a score or letter Claude saved meanwhile.
     */
    async updateJob(updatedJob: SavedJob, base?: SavedJob) {
        // Before anything async, so a second save right after this one compares with this one.
        const before = base ?? lastSeen.get(versionKey(updatedJob));
        lastSeen.set(versionKey(updatedJob), updatedJob);
        const userId = await getUserId();

        // Only used if this browser has no copy of the job, as when another tab made room by dropping it.
        // Without a base, all of it counts as edited.
        let waiting: LocalJob = { ...updatedJob, updatedAt: Date.now(), _synced: true, _unsavedFrom: before ?? { id: updatedJob.id } as SavedJob };

        // Use atomic modify to prevent race conditions during concurrent updates (e.g. analysis finish vs user edit)
        const edit = (j: LocalJob): LocalJob => {
            if (j.id !== updatedJob.id) return j;
            // Local-only. A job that is also in the database keeps track of its edits even when the session can't be read.
            if (!userId && !j._synced) return { ...updatedJob, updatedAt: Date.now() };
            const local = withoutBase(j);
            const merged = mergeJob(local, before ?? local, updatedJob);
            waiting = sameValue(merged, local) ? j : {
                ...merged,
                // Always later than before, so a write can tell whether the job was edited again.
                updatedAt: Math.max(Date.now(), (j.updatedAt || 0) + 1),
                _unsavedFrom: j._unsavedFrom || local,
            };
            return waiting;
        };
        const updated = await changeLocal(current => {
            if (current.some(j => j.id === updatedJob.id)) return current.map(edit);
            return userId && !deleted.has(updatedJob.id) ? [waiting, ...current] : current;
        });

        // Cloud sync happens in background after local persistence
        if (userId) queuePush(userId, waiting);

        return updated.map(withoutBase);
    },

    async syncLocalToCloud() {
        const userId = await getUserId();
        if (!userId) return;

        const localJobs: SavedJob[] = await Vault.getSecure(STORAGE_KEYS.JOBS_HISTORY) || [];
        if (localJobs.length === 0) return;

        try {
            // 1. Check cloud state
            const { data: cloudJobs, error } = await dataClient
                .from('jobs')
                .select('id')
                .eq('user_id', userId);

            if (error) {
                console.error("Sync: Failed to fetch cloud IDs", error);
                return;
            }

            const cloudIds = new Set(cloudJobs?.map(j => j.id) || []);

            // 2. Identify jobs that need to be uploaded
            const missingFromCloud = localJobs.filter(l => !cloudIds.has(l.id));

            if (missingFromCloud.length > 0) {
                console.log(`Sync: Uploading ${missingFromCloud.length} unsynced jobs to cloud...`);

                // Upload in small batches to avoid hitting limits
                for (const job of missingFromCloud) {
                    await dataClient.from('jobs').insert({
                        user_id: userId,
                        id: job.id,
                        job_title: job.analysis?.distilledJob?.roleTitle || job.position || 'Untitled Role',
                        company: job.analysis?.distilledJob?.companyName || job.company || 'Unknown Company',
                        original_text: job.description,
                        location: job.analysis?.distilledJob?.location || job.location,
                        url: job.url,
                        analysis: toCloudAnalysis(job),
                        canonical_role: job.analysis?.distilledJob?.canonicalTitle,
                        status: (job.status === 'analyzing' || !job.status) ? 'saved' : job.status,
                        resume_id: job.resumeId,
                        cover_letter: job.coverLetter,
                        cover_letter_critique: job.coverLetterCritique,
                        date_added: new Date(job.dateAdded || Date.now()).toISOString(),
                        source_type: 'manual',
                        fit_score: job.analysis?.compatibilityScore
                    });
                }
                console.log("Sync: Bulk upload complete.");
            }
        } catch (err) {
            console.error("Sync: Fatal error during sync", err);
        }
    },

    async deleteJob(id: string) {
        const userId = await getUserId();

        // After anything still being sent or loaded, or a job that is still being added would come back.
        return cloudQueue.enqueue(async () => {
            // Server first: a job removed only here would come back on the next load.
            if (userId) {
                const { error } = await withTimeout(dataClient.from('jobs').delete().eq('id', id).eq('user_id', userId));
                if (error) throw error;
            }
            deleted.add(id);

            // Use atomic modify to prevent race conditions during deletion
            return changeLocal(current => current.filter(j => j.id !== id));
        });
    }
};
