import { dataClient } from '../../lib/data-client';
import { Vault, getUserId } from './storageCore';
import { STORAGE_KEYS } from '../../constants';
import { OperationQueue, withTimeout } from '../../utils/promiseUtils';
import { sameValue } from './jobMerge';
import { mergeTranscript } from './transcriptMerge';
import { toSafeTranscript } from './safeRecords';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { Transcript } from '../../modules/grad/types';

/**
 * `_unsavedFrom` is the transcript before edits the database hasn't confirmed yet, so they can be
 * put onto whatever is stored by then. Null means nothing is waiting; missing means the copy is
 * older than this field.
 */
type LocalTranscript = Transcript & { _unsavedFrom?: Transcript | null };

const withoutBase = (transcript: LocalTranscript): Transcript => {
    const rest = { ...transcript };
    delete rest._unsavedFrom;
    return rest;
};

/** For the screens. What is stored stays as it is. */
const toShow = (transcript: LocalTranscript | null | undefined): Transcript | null => transcript ? toSafeTranscript(withoutBase(transcript)) : null;

const NOTHING: Transcript = { id: '', semesters: [], dateUploaded: 0 };

/** One database read or write at a time, so quick saves land in order. */
const cloudQueue = new OperationQueue();
const MAX_ATTEMPTS = 3;

const readCache = () => Vault.getSecure<LocalTranscript>(STORAGE_KEYS.TRANSCRIPT_CACHE);
const writeCache = (change: (current: LocalTranscript | null) => LocalTranscript | null) =>
    Vault.modifySecure<LocalTranscript | null>(STORAGE_KEYS.TRANSCRIPT_CACHE, change);

const readRow = (userId: string) => withTimeout(
    dataClient
        .from('transcripts')
        .select('id, content, updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()
);

/**
 * Sends the waiting edits. Claude saves to the same row, so this reads it first, changes only what
 * was edited, and starts over if the row changed in between. `replace` overwrites it instead.
 */
const push = async (userId: string, replace = false): Promise<Transcript | null> => {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const local = await readCache();
        if (!local?._unsavedFrom) return local ? withoutBase(local) : null;

        const { data: row, error: readError } = await readRow(userId);
        if (readError) throw readError;

        const edited = withoutBase(local);
        const stored = row?.content as Transcript | undefined;
        const merged: Transcript = {
            ...(stored && !replace ? mergeTranscript(stored, local._unsavedFrom, edited) : edited),
            // Older copies of the app take the database's only if it is over a second newer.
            dateUploaded: Math.max(Date.now(), edited.dateUploaded || 0, (stored?.dateUploaded || 0) + 2000),
        };
        const payload = {
            user_id: userId,
            university: merged.university,
            program: merged.program,
            content: merged,
            updated_at: new Date().toISOString(),
        };

        if (row) {
            const update = dataClient.from('transcripts').update(payload).eq('id', row.id);
            // The exact stored text: a Date would drop the microseconds and never match.
            const { data: written, error } = await withTimeout(
                (row.updated_at ? update.eq('updated_at', row.updated_at) : update.is('updated_at', null)).select('id')
            );
            if (error) throw error;
            if (!written?.length) continue;
        } else {
            // Nothing else stops a second row per user, so the first one takes the user's own ID as its key.
            const { error } = await withTimeout(dataClient.from('transcripts').insert({ id: userId, ...payload }));
            if (error?.code === '23505') continue;
            if (error) throw error;
        }

        const saved = await writeCache(current => {
            if (!current) return current;
            if (current.dateUploaded === local.dateUploaded) return { ...merged, _unsavedFrom: null };
            // Edited again meanwhile: only the later edit is still waiting.
            return { ...mergeTranscript(merged, edited, withoutBase(current)), dateUploaded: current.dateUploaded, _unsavedFrom: merged };
        });
        return saved ? withoutBase(saved) : merged;
    }
    throw new Error('The transcript kept changing elsewhere; its edits are kept in this browser until the next save or load.');
};

/** Brings this browser's copy and the database's together. */
const sync = async (userId: string): Promise<Transcript | null> => {
    const local = await readCache() || null;
    if (local?._unsavedFrom) return push(userId);

    const { data: row, error } = await readRow(userId);
    const stored = row?.content as Transcript | undefined;
    if (error) throw error;
    if (!stored) return local && withoutBase(local);

    // A copy from before `_unsavedFrom` that is newer was never uploaded.
    const neverSent = local && local._unsavedFrom === undefined && (local.dateUploaded || 0) > (stored.dateUploaded || 0) + 1000;
    const latest = await writeCache(current => {
        // Edited while this was loading.
        if (!sameValue(current, local)) return current;
        return neverSent ? { ...local, _unsavedFrom: stored } : { ...stored, _unsavedFrom: null };
    });
    if (neverSent) return push(userId);
    return latest && withoutBase(latest);
};

export const TranscriptStorage = {
    /** Sends any edits still waiting. False if they couldn't be sent. */
    async sendWaitingTranscript(): Promise<boolean> {
        const local = await readCache().catch(() => undefined);
        if (!local?._unsavedFrom) return true;
        const userId = await getUserId();
        if (!userId) return false;
        return cloudQueue.enqueue(() => push(userId)).then(() => true, err => {
            console.error('[TranscriptStorage] Sending waiting edits failed:', err);
            return false;
        });
    },

    /**
     * Throws when the account's transcript couldn't be loaded and this browser has no copy to show,
     * so that never looks like having none. Pass `signedIn` when someone is, in case the session can't be read.
     */
    async getTranscript(signedIn = false): Promise<Transcript | null> {
        const userId = await getUserId();
        if (!userId) {
            const local = toShow(await readCache());
            if (!local && signedIn) throw new Error(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
            return local;
        }

        return cloudQueue.enqueue(() => sync(userId)).then(toShow, async err => {
            console.error('[TranscriptStorage] Sync failed:', err);
            const local = toShow(await readCache());
            if (!local) throw new Error(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
            return local;
        });
    },

    /**
     * Saves what changed since `loaded`, the transcript as this screen last had it, and keeps what
     * changed elsewhere. Without `loaded` this is a new upload, which replaces the stored one.
     * Returns the transcript as saved.
     */
    async saveTranscript(transcript: Transcript, loaded?: Transcript): Promise<Transcript> {
        const next = withoutBase(transcript);
        const local = await writeCache(current => {
            const cached = current && withoutBase(current);
            const content = loaded && cached ? mergeTranscript(cached, loaded, next) : next;
            return {
                ...content,
                // Every change is dated, so other devices pick it up.
                dateUploaded: Math.max(Date.now(), (cached?.dateUploaded || 0) + 2000),
                _unsavedFrom: current?._unsavedFrom ?? cached ?? loaded ?? NOTHING,
            };
        });
        const saved = toSafeTranscript(withoutBase(local!));

        const userId = await getUserId();
        if (!userId) return saved;
        return toShow(await cloudQueue.enqueue(() => push(userId, !loaded))) ?? saved;
    }
};
