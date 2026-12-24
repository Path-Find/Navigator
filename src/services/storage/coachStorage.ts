import { dataClient } from '../../lib/data-client';
import { Vault, getUserId } from './storageCore';
import { requireUserId } from './session';
import { STORAGE_KEYS } from '../../constants';
import { withTimeout } from '../../utils/promiseUtils';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { RoleModelProfile, TargetJob } from '../../types';

/**
 * This browser's copy. `_synced` means the account has had it, so one that is gone from the account
 * was removed elsewhere. Copies from before this field may never have been uploaded, so they are kept.
 */
export type LocalCopy<T> = T & { _synced?: boolean };

const inAccount = <T extends object>(item: T): LocalCopy<T> => ({ ...item, _synced: true });

export const withoutSynced = <T extends object>(item: LocalCopy<T>): T => {
    const rest = { ...item };
    delete rest._synced;
    return rest;
};

// Goal saves run one at a time: each writes the whole list, so overlapping ones would undo each other.
let lastGoalSave: Promise<unknown> = Promise.resolve();
const afterLastGoalSave = <T>(save: () => Promise<T>): Promise<T> => {
    const result = lastGoalSave.then(save);
    lastGoalSave = result.catch(() => {});
    return result;
};

/**
 * The two loads throw when the account's list couldn't be loaded and this browser has none to show,
 * so that never looks like having none. Pass `signedIn` when someone is, in case the session can't be read.
 */
export const CoachStorage = {
    async getRoleModels(signedIn = false): Promise<RoleModelProfile[]> {
        const userId = await getUserId();
        let failed = signedIn && !userId;
        // Undefined when this browser's copy can't be read. The database has them, and replaces it below.
        let roleModels = await Vault.getSecure<LocalCopy<RoleModelProfile>[]>(STORAGE_KEYS.ROLE_MODELS) || [];
        if (userId) {
            try {
                const { data, error } = await withTimeout(
                    dataClient
                        .from('role_models')
                        .select('*')
                        .eq('user_id', userId)
                        .order('created_at', { ascending: false })
                );

                if (error) {
                    console.error("Cloud Sync Error (Get Role Models):", error);
                    failed = true;
                } else if (data) {
                    const cloudModels = data.map(row => inAccount<RoleModelProfile>({ ...row.content, id: row.id }));
                    const cloudIds = new Set(cloudModels.map(m => m.id));
                    const unsyncedModels = roleModels.filter(m => !cloudIds.has(m.id) && !m._synced);

                    roleModels = [...cloudModels, ...unsyncedModels];
                    await Vault.setSecure(STORAGE_KEYS.ROLE_MODELS, roleModels);
                }
            } catch (err) {
                console.warn("Exception during cloud role models fetch:", err);
                failed = true;
            }
        }
        if (failed && roleModels.length === 0) throw new Error(ERROR_MESSAGES.COACH_NOT_LOADED);
        return roleModels.map(withoutSynced);
    },

    async addRoleModel(roleModel: RoleModelProfile) {
        const localResult = await Vault.getSecure<LocalCopy<RoleModelProfile>[]>(STORAGE_KEYS.ROLE_MODELS);
        if (localResult === undefined) {
             console.error("[CoachStorage] Decryption error. Aborting addRoleModel.");
             throw new Error("Storage unavailable");
        }
        const updated = [inAccount(roleModel), ...(localResult || [])];
        const userId = await requireUserId();

        // Server first: a change kept only here is lost on the next load.
        const { error } = await withTimeout(
            dataClient.from('role_models').insert({
                id: roleModel.id,
                user_id: userId,
                name: roleModel.name,
                content: roleModel
            })
        );
        if (error) throw error;
        await Vault.setSecure(STORAGE_KEYS.ROLE_MODELS, updated);

        return updated.map(withoutSynced);
    },

    async deleteRoleModel(id: string) {
        const existing: LocalCopy<RoleModelProfile>[] = await Vault.getSecure(STORAGE_KEYS.ROLE_MODELS) || [];
        const updated = existing.filter(rm => rm.id !== id);
        await requireUserId();

        // Server first: a change kept only here is undone by the next load.
        const { error } = await withTimeout(
            dataClient.from('role_models').delete().eq('id', id)
        );
        if (error) throw error;
        await Vault.setSecure(STORAGE_KEYS.ROLE_MODELS, updated);

        return updated.map(withoutSynced);
    },

    async getTargetJobs(signedIn = false): Promise<TargetJob[]> {
        const userId = await getUserId();
        let failed = signedIn && !userId;
        // Undefined when this browser's copy can't be read. The database has them, and replaces it below.
        let targetJobs = await Vault.getSecure<LocalCopy<TargetJob>[]>(STORAGE_KEYS.TARGET_JOBS) || [];
        if (userId) {
            try {
                const { data, error } = await withTimeout(
                    dataClient
                        .from('target_jobs')
                        .select('*')
                        .eq('user_id', userId)
                        .order('date_added', { ascending: false })
                );

                if (error) {
                    console.error("Cloud Sync Error (Get Target Jobs):", error);
                    failed = true;
                } else if (data) {
                    const cloudTargets = data.map(row => inAccount<TargetJob>({
                        id: row.id,
                        title: row.title,
                        description: row.description,
                        roleModelId: row.role_model_id,
                        gapAnalysis: row.gap_analysis,
                        roadmap: row.roadmap,
                        type: row.type,
                        strictMode: row.strict_mode,
                        dateAdded: new Date(row.date_added).getTime()
                    }));

                    const cloudIds = new Set(cloudTargets.map(t => t.id));
                    const unsyncedTargets = targetJobs.filter(t => !cloudIds.has(t.id) && !t._synced);

                    targetJobs = [...cloudTargets, ...unsyncedTargets].sort((a, b) => b.dateAdded - a.dateAdded);
                    await Vault.setSecure(STORAGE_KEYS.TARGET_JOBS, targetJobs);
                }
            } catch (err) {
                console.warn("Exception during cloud target jobs fetch:", err);
                failed = true;
            }
        }
        if (failed && targetJobs.length === 0) throw new Error(ERROR_MESSAGES.COACH_NOT_LOADED);
        return targetJobs.map(withoutSynced);
    },

    /** Adds a goal. To change one, use `patchTargetJob`. */
    saveTargetJob(targetJob: TargetJob) {
        return afterLastGoalSave(() => CoachStorage.writeTargetJob(targetJob, () => targetJob, true));
    },

    /**
     * Changes only the given fields, on the goal as it is once earlier saves finish. One removed
     * elsewhere stays removed, and is gone from the list this returns.
     */
    patchTargetJob(targetJob: TargetJob, change: (current: TargetJob) => Partial<TargetJob>) {
        return afterLastGoalSave(() => CoachStorage.writeTargetJob(targetJob, change));
    },

    async writeTargetJob(original: TargetJob, change: (current: TargetJob) => Partial<TargetJob>, isNew = false) {
        const localResult = await Vault.getSecure<LocalCopy<TargetJob>[]>(STORAGE_KEYS.TARGET_JOBS);
        if (localResult === undefined) {
             console.error("[CoachStorage] Decryption error. Aborting saveTargetJob.");
             throw new Error("Storage unavailable");
        }
        const existing = localResult || [];
        const index = existing.findIndex(tj => tj.id === original.id);
        const current = withoutSynced(existing[index] ?? original);
        const targetJob = inAccount<TargetJob>({ ...current, ...change(current) });
        let updated: LocalCopy<TargetJob>[];

        if (index !== -1) {
            updated = [...existing];
            updated[index] = targetJob;
        } else {
            updated = [targetJob, ...existing];
        }

        const userId = await requireUserId();

        const row = {
            id: targetJob.id,
            user_id: userId,
            title: targetJob.title,
            description: targetJob.description,
            role_model_id: targetJob.roleModelId,
            gap_analysis: targetJob.gapAnalysis,
            roadmap: targetJob.roadmap,
            type: targetJob.type || 'goal',
            strict_mode: targetJob.strictMode ?? true,
            date_added: new Date(targetJob.dateAdded).toISOString()
        };
        // Only one the account never had may be added.
        const canAdd = index === -1 ? isNew : !existing[index]._synced;
        const table = dataClient.from('target_jobs');

        // Server first: a change kept only here is undone by the next load.
        const { data, error } = await withTimeout<{ data: unknown[] | null; error: unknown }>(
            canAdd ? table.upsert(row) : table.update(row).eq('id', row.id).eq('user_id', userId).select('id')
        );
        if (error) throw error;
        if (!canAdd && !data?.length) updated = existing.filter(tj => tj.id !== targetJob.id);
        await Vault.setSecure(STORAGE_KEYS.TARGET_JOBS, updated);

        return updated.map(withoutSynced);
    },

    async deleteTargetJob(id: string) {
        const existing: LocalCopy<TargetJob>[] = await Vault.getSecure(STORAGE_KEYS.TARGET_JOBS) || [];
        const updated = existing.filter(tj => tj.id !== id);
        await requireUserId();

        // Server first: a change kept only here is undone by the next load.
        const { error } = await withTimeout(
            dataClient.from('target_jobs').delete().eq('id', id)
        );
        if (error) throw error;
        await Vault.setSecure(STORAGE_KEYS.TARGET_JOBS, updated);

        return updated.map(withoutSynced);
    }
};
