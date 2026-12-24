import { dataClient } from '../lib/data-client';
import { authClient } from '../lib/auth-client';
import { Vault, getUserId, invalidateUserIdCache } from './storage/storageCore';
import { JobStorage } from './storage/jobStorage';
import { ResumeStorage } from './storage/resumeStorage';
import { SkillStorage } from './storage/skillStorage';
import { CoachStorage, withoutSynced, type LocalCopy } from './storage/coachStorage';
import { TranscriptStorage } from './storage/transcriptStorage';
import { saveEdits } from './storage/unsavedEdits';
import { STORAGE_KEYS } from '../constants';
import { withTimeout } from '../utils/promiseUtils';
import { canonicalSkillKey, mergeSkillRecords } from '../modules/skills/skillUtils';

import type { CustomSkill, RoleModelProfile, TargetJob } from '../types';
import type { Transcript } from '../modules/grad/types';

/** A read that fails, or never answers, comes back as an error, so nothing waits for it forever. */
const settled = <T>(read: PromiseLike<T>) => withTimeout(read).catch((error: unknown) => ({ data: null, error }));

/** Marks these skills as the account's, so that removing one later isn't undone by this browser's copy. */
const markSkills = async (userId: string, local: CustomSkill[], keys: Set<string>) => {
    const isUnmarked = (skill: CustomSkill) => skill.user_id !== userId && keys.has(canonicalSkillKey(skill.name));
    if (!local.some(isUnmarked)) return;
    await Vault.modifySecure<CustomSkill[]>(STORAGE_KEYS.SKILLS, current =>
        (current || []).map(skill => isUnmarked(skill) ? { ...skill, user_id: userId } : skill));
};

/** Marks what the account has now, so that removing it elsewhere later isn't undone by this copy. */
const markSynced = async <T extends { id: string }>(key: string, local: LocalCopy<T>[], ids: Set<string>) => {
    if (!local.some(item => ids.has(item.id) && !item._synced)) return;
    await Vault.modifySecure<LocalCopy<T>[]>(key, current =>
        (current || []).map(item => ids.has(item.id) ? { ...item, _synced: true } : item));
};

export const Storage = {
    ...JobStorage,
    ...ResumeStorage,
    ...SkillStorage,
    ...CoachStorage,
    ...TranscriptStorage,


    async syncLocalToCloud() {
        const userId = await getUserId();
        if (!userId) return;

        // Fetch local data and cloud ID state in parallel to identify deltas
        const [
            localSkills,
            localRoleModels,
            localTargetJobs,
            localTranscript,
            { data: cloudSkills, error: skillsError },
            { data: cloudModels, error: modelsError },
            { data: cloudTargets, error: targetsError },
            { data: cloudTranscript, error: transcriptError }
        ] = await Promise.all([
            Vault.getSecure<CustomSkill[]>(STORAGE_KEYS.SKILLS),
            Vault.getSecure<LocalCopy<RoleModelProfile>[]>(STORAGE_KEYS.ROLE_MODELS),
            Vault.getSecure<LocalCopy<TargetJob>[]>(STORAGE_KEYS.TARGET_JOBS),
            Vault.getSecure<Transcript>(STORAGE_KEYS.TRANSCRIPT_CACHE),
            settled(dataClient.from('user_skills').select('name').eq('user_id', userId)),
            settled(dataClient.from('role_models').select('id').eq('user_id', userId)),
            settled(dataClient.from('target_jobs').select('id').eq('user_id', userId)),
            settled(dataClient.from('transcripts').select('id').eq('user_id', userId).limit(1).maybeSingle())
        ]);

        const syncTasks: (Promise<any> | PromiseLike<any>)[] = [];

        // Without the server's list, everything looks missing and older local copies
        // would overwrite newer ones, so skip any table that couldn't be read.

        // 1. Sync Jobs. One by one and in line with other saves, so a job deleted meanwhile isn't sent back.
        syncTasks.push(JobStorage.sendWaitingJobs());

        // 3. Sync Skills (Corrected N+1 by Batching)
        if (!skillsError && localSkills && localSkills.length > 0) {
            const cloudKeys = new Set(cloudSkills?.map(s => canonicalSkillKey(s.name)) || []);
            // A copy that came from this account and is gone from it was removed elsewhere, so it isn't sent back.
            const missingFromCloud = mergeSkillRecords(localSkills.filter(s => !cloudKeys.has(canonicalSkillKey(s.name)) && s.user_id !== userId));
            syncTasks.push(markSkills(userId, localSkills, cloudKeys));

            if (missingFromCloud.length > 0) {
                const payload = missingFromCloud.map(skill => ({
                    user_id: userId,
                    name: skill.name,
                    proficiency: skill.proficiency,
                    evidence: skill.evidence,
                    updated_at: new Date().toISOString()
                }));
                syncTasks.push(withTimeout(dataClient.from('user_skills').upsert(payload, { onConflict: 'user_id,name' })).then(({ error }) => {
                    if (error) {
                        console.error("Cloud Sync Error (Sync Skills):", error);
                        throw new Error(`Sync Skills failed: ${error.message}`);
                    }
                    return markSkills(userId, missingFromCloud, new Set(missingFromCloud.map(s => canonicalSkillKey(s.name))));
                }));
            }
        }

        // 4. Sync Coach Models
        if (!modelsError && localRoleModels && localRoleModels.length > 0) {
            const cloudIds = new Set(cloudModels?.map(m => m.id) || []);
            const missingFromCloud = localRoleModels.filter(m => !cloudIds.has(m.id) && !m._synced);
            syncTasks.push(markSynced(STORAGE_KEYS.ROLE_MODELS, localRoleModels, cloudIds));

            if (missingFromCloud.length > 0) {
                const payload = missingFromCloud.map(model => ({
                    id: model.id,
                    user_id: userId,
                    name: model.name,
                    content: withoutSynced(model)
                }));
                syncTasks.push(withTimeout(dataClient.from('role_models').insert(payload)).then(({ error }) => {
                    if (error) {
                        console.error("Cloud Sync Error (Sync Role Models):", error);
                        throw new Error(`Sync Role Models failed: ${error.message}`);
                    }
                    return markSynced(STORAGE_KEYS.ROLE_MODELS, missingFromCloud, new Set(missingFromCloud.map(m => m.id)));
                }));
            }
        }

        // 5. Sync Target Jobs
        if (!targetsError && localTargetJobs && localTargetJobs.length > 0) {
            const cloudIds = new Set(cloudTargets?.map(t => t.id) || []);
            const missingFromCloud = localTargetJobs.filter(t => !cloudIds.has(t.id) && !t._synced);
            syncTasks.push(markSynced(STORAGE_KEYS.TARGET_JOBS, localTargetJobs, cloudIds));

            if (missingFromCloud.length > 0) {
                const payload = missingFromCloud.map(target => ({
                    id: target.id,
                    user_id: userId,
                    title: target.title,
                    description: target.description,
                    role_model_id: target.roleModelId,
                    gap_analysis: target.gapAnalysis,
                    roadmap: target.roadmap,
                    type: target.type || 'goal',
                    strict_mode: target.strictMode ?? true,
                    date_added: new Date(target.dateAdded || Date.now()).toISOString()
                }));
                syncTasks.push(withTimeout(dataClient.from('target_jobs').upsert(payload)).then(({ error }) => {
                    if (error) {
                        console.error("Cloud Sync Error (Sync Target Jobs):", error);
                        throw new Error(`Sync Target Jobs failed: ${error.message}`);
                    }
                    return markSynced(STORAGE_KEYS.TARGET_JOBS, missingFromCloud, new Set(missingFromCloud.map(t => t.id)));
                }));
            }
        }

        // 6. Sync Transcripts
        if (!transcriptError && localTranscript && !cloudTranscript) {
            // Passed as unchanged, so it can't overwrite a copy saved meanwhile.
            syncTasks.push(this.saveTranscript(localTranscript, localTranscript));
        }

        const results = await Promise.allSettled(syncTasks);

        const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failures.length > 0) {
            console.error(`[Sync] ${failures.length}/${syncTasks.length} sync tasks failed:`, failures.map(f => f.reason));
        }
    },

    /**
     * Sends resume, job and transcript edits still waiting. Says what is left, or null when all of
     * it is saved. `onlyOnScreen` means this browser doesn't keep it for signing in again.
     */
    async sendUnsaved(): Promise<{ what: string; isJob: boolean; signedIn: boolean; onlyOnScreen?: boolean } | null> {
        invalidateUserIdCache();
        const onScreen = await saveEdits();
        const job = await JobStorage.sendWaitingJobs();
        const transcriptSaved = await TranscriptStorage.sendWaitingTranscript();
        if (!onScreen && !job && transcriptSaved) return null;

        // Asks the server: the remembered session can outlast the real one.
        const signedIn = await withTimeout(authClient.getSession({ forceFetch: true }))
            .then(({ data }) => Boolean(data.session), () => false);
        if (onScreen) return { what: onScreen, isJob: false, signedIn, onlyOnScreen: true };
        if (job) return { what: [job.position, job.company].filter(Boolean).join(' at '), isJob: true, signedIn };
        return { what: 'your transcript', isJob: false, signedIn };
    },

    async signOut() {
        await authClient.signOut();
    },

    // Legacy support for feedback and optimization logging if needed
    async submitFeedback(jobId: string, rating: 1 | -1, context: string) {
        const userId = await getUserId();
        if (userId) {
            await dataClient.from('feedback').insert({ user_id: userId, job_id: jobId, rating, context });
        }
    }
};
