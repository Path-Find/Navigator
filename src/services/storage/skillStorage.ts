import { dataClient } from '../../lib/data-client';
import { Vault, getUserId } from './storageCore';
import { requireUserId } from './session';
import { STORAGE_KEYS } from '../../constants';
import { withTimeout } from '../../utils/promiseUtils';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { CustomSkill } from '../../types';
import { canonicalSkillKey, canonicalSkillName, mergeSkillRecords } from '../../modules/skills/skillUtils';

type SkillChanges = Partial<Pick<CustomSkill, 'proficiency' | 'evidence'>>;

/** The stored skill with this name, however it is spelled. With several, the one the screens show. */
const findStored = async (userId: string, name: string): Promise<CustomSkill | undefined> => {
    const { data, error } = await withTimeout(
        dataClient.from('user_skills').select('*').eq('user_id', userId)
    );
    if (error) throw error;
    const key = canonicalSkillKey(name);
    const matches = (data as CustomSkill[]).filter(skill => canonicalSkillKey(skill.name) === key);
    const shown = mergeSkillRecords(matches)[0];
    return matches.find(skill => skill.id === shown.id);
};

/**
 * Adds the skill, or applies `changes` to the stored one. Throws when that didn't reach the
 * account: a change kept only here is undone by the next load.
 */
const write = async (name: string, changes?: SkillChanges): Promise<CustomSkill> => {
    const userId = await requireUserId();
    let saved = await findStored(userId, name);
    if (!saved || changes) {
        const updated_at = new Date().toISOString();
        const table = dataClient.from('user_skills');
        const { data, error } = await withTimeout(
            (saved
                ? table.update({ ...changes, updated_at }).eq('user_id', userId).eq('name', saved.name)
                : table.insert({ proficiency: 'learning', ...changes, user_id: userId, name: canonicalSkillName(name), updated_at })
            ).select().single()
        );
        // Added elsewhere since it was looked up, so this time it is found.
        if (error?.code === '23505') return write(name, changes);
        if (error) throw error;
        saved = data as CustomSkill;
    }

    const localSkills: CustomSkill[] = await Vault.getSecure(STORAGE_KEYS.SKILLS) || [];
    await Vault.setSecure(STORAGE_KEYS.SKILLS, [...localSkills.filter(s => s.name !== saved.name), saved]);
    return saved;
};

export const SkillStorage = {
    /**
     * Throws when the account's skills couldn't be loaded and this browser has none to show, so that
     * never looks like having none. Pass `signedIn` when someone is, in case the session can't be read.
     */
    async getSkills(signedIn = false): Promise<CustomSkill[]> {
        const userId = await getUserId();
        let failed = signedIn && !userId;
        // Undefined when this browser's copy can't be read. The database has the skills, and replaces it below.
        let skills: CustomSkill[] = await Vault.getSecure<CustomSkill[]>(STORAGE_KEYS.SKILLS) || [];

        if (userId) {
            try {
                const { data, error } = await withTimeout(
                    dataClient
                        .from('user_skills')
                        .select('*')
                        .eq('user_id', userId)
                        .order('name')
                );

                if (error) {
                    console.error("Cloud Sync Error (Get Skills):", error);
                    failed = true;
                } else if (data) {
                    const cloudSkills: CustomSkill[] = data.map(row => ({
                        id: row.id,
                        user_id: row.user_id,
                        name: row.name,
                        proficiency: row.proficiency,
                        evidence: row.evidence,
                        created_at: row.created_at,
                        updated_at: row.updated_at
                    }));

                    const cloudKeys = new Set(cloudSkills.map((s: CustomSkill) => canonicalSkillKey(s.name)));
                    // A copy that came from this account and is gone from it was removed elsewhere. One the account
                    // has under another spelling isn't kept, or it would be uploaded once the account's is removed.
                    const unsyncedSkills = skills.filter((s: CustomSkill) => !cloudKeys.has(canonicalSkillKey(s.name)) && s.user_id !== userId);

                    skills = [...cloudSkills, ...unsyncedSkills].sort((a, b) => a.name.localeCompare(b.name));
                    await Vault.setSecure(STORAGE_KEYS.SKILLS, skills);
                }
            } catch (err) {
                console.warn("Exception during cloud skills fetch:", err);
                failed = true;
            }
        }
        if (failed && skills.length === 0) throw new Error(ERROR_MESSAGES.SKILLS_NOT_LOADED);
        return skills;
    },

    /** Adds a skill as one being learned. One that is there already stays as it is. */
    addSkill: (name: string) => write(name),

    /** Changes only the given fields, and adds the skill if it isn't there. */
    saveSkill: ({ name, ...changes }: { name: string } & SkillChanges) => write(name, changes),

    async deleteSkill(name: string) {
        const userId = await requireUserId();
        // Server first: a change kept only here is undone by the next load.
        const { error } = await withTimeout(
            dataClient.from('user_skills').delete().eq('user_id', userId).eq('name', name)
        );
        if (error) throw error;

        const localSkills: CustomSkill[] = await Vault.getSecure(STORAGE_KEYS.SKILLS) || [];
        await Vault.setSecure(STORAGE_KEYS.SKILLS, localSkills.filter(s => s.name !== name));
    }
};
