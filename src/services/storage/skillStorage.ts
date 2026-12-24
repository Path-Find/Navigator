import { dataClient } from '../../lib/data-client';
import { Vault, getUserId } from './storageCore';
import { requireUserId } from './session';
import { STORAGE_KEYS } from '../../constants';
import { withTimeout } from '../../utils/promiseUtils';
import type { CustomSkill } from '../../types';
import { canonicalSkillName } from '../../modules/skills/skillUtils';

export const SkillStorage = {
    async getSkills(): Promise<CustomSkill[]> {
        const userId = await getUserId();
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

                    const cloudNames = new Set(cloudSkills.map((s: CustomSkill) => s.name));
                    // A copy that came from this account and is gone from it was removed elsewhere.
                    const unsyncedSkills = skills.filter((s: CustomSkill) => !cloudNames.has(s.name) && s.user_id !== userId);

                    skills = [...cloudSkills, ...unsyncedSkills].sort((a, b) => a.name.localeCompare(b.name));
                    await Vault.setSecure(STORAGE_KEYS.SKILLS, skills);
                }
            } catch (err) {
                console.warn("Exception during cloud skills fetch:", err);
            }
        }
        return skills;
    },

    /** Throws when the change didn't reach the account: kept only here, the next load would undo it. */
    async saveSkill(skill: Partial<CustomSkill>): Promise<CustomSkill> {
        const normalizedSkill = {
            ...skill,
            ...(typeof skill.name === 'string' ? { name: canonicalSkillName(skill.name) } : {}),
        };
        const userId = await requireUserId();
        const { data, error } = await withTimeout(
            dataClient
                .from('user_skills')
                .upsert({
                    user_id: userId,
                    name: normalizedSkill.name,
                    proficiency: normalizedSkill.proficiency,
                    evidence: normalizedSkill.evidence,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'user_id,name' })
                .select()
                .single()
        );

        if (error) throw error;

        const localSkills: CustomSkill[] = await Vault.getSecure(STORAGE_KEYS.SKILLS) || [];
        const updated = localSkills.filter(s => s.name !== normalizedSkill.name);
        updated.push(data);
        await Vault.setSecure(STORAGE_KEYS.SKILLS, updated);

        return data as CustomSkill;
    },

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
