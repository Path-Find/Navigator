import { dataClient } from '../../lib/data-client';
import { getUserId, areBlocksEqual } from './storageCore';
import { withTimeout } from '../../utils/promiseUtils';
import type { ResumeProfile } from '../../types';

const DEFAULT_PROFILE: ResumeProfile = { id: 'primary', name: 'Primary Experience', blocks: [] };

/**
 * The profile can also change outside this tab: Claude adds and removes facts
 * through the MCP server. Keep those changes when saving what this tab changed.
 */
const keepOutsideChanges = (next: ResumeProfile, loaded?: ResumeProfile, stored?: ResumeProfile): ResumeProfile => {
    if (!loaded || !stored) return next;
    if (JSON.stringify(next.candidateProfile) === JSON.stringify(loaded.candidateProfile)) {
        return { ...next, candidateProfile: stored.candidateProfile };
    }
    const loadedIds = new Set((loaded.candidateProfile?.facts ?? []).map(fact => fact.id));
    const storedFacts = stored.candidateProfile?.facts ?? [];
    const storedIds = new Set(storedFacts.map(fact => fact.id));
    const facts = [
        ...(next.candidateProfile?.facts ?? []).filter(fact => storedIds.has(fact.id) || !loadedIds.has(fact.id)),
        ...storedFacts.filter(fact => !loadedIds.has(fact.id)),
    ];
    if (!next.candidateProfile && facts.length === 0) return next;
    return { ...next, candidateProfile: { signals: [], stories: [], ...next.candidateProfile, facts } };
};

export const ResumeStorage = {
    async getResumes(): Promise<ResumeProfile[]> {
        const userId = await getUserId();
        if (!userId) return [{ ...DEFAULT_PROFILE }];

        const { data, error } = await dataClient
            .from('resumes')
            .select('profile_id, content')
            .eq('user_id', userId)
            .order('profile_id');

        // Never answer a failed read with a blank profile: callers would save it
        // back over the real one.
        if (error) throw new Error(`Failed to fetch resumes: ${error.message}`);

        if (!data || data.length === 0) return [{ ...DEFAULT_PROFILE }];

        return data.map(row => {
            const p = typeof row.content === 'string' ? JSON.parse(row.content) : row.content;
            return p as ResumeProfile;
        });
    },

    /**
     * Writes the given profiles. Profiles that are not in the list are left alone.
     * Pass the profiles as they were loaded to keep facts added elsewhere since then.
     */
    async saveResumes(resumes: ResumeProfile[], loaded: ResumeProfile[] = []) {
        const userId = await getUserId();
        if (!userId) return;

        const now = Date.now();
        const stored = loaded.length > 0 ? await this.getResumes() : [];
        const updatedResumes = resumes.map(resume => ({
            ...keepOutsideChanges(resume, loaded.find(r => r.id === resume.id), stored.find(r => r.id === resume.id)),
            updatedAt: now,
        }));

        const upserts = updatedResumes.map(profile =>
            withTimeout(
                dataClient.from('resumes').upsert(
                    {
                        user_id: userId,
                        profile_id: profile.id,
                        name: profile.name || 'Default Profile',
                        content: profile,
                        updated_at: new Date().toISOString(),
                    },
                    { onConflict: 'user_id,profile_id' }
                )
            ).then(({ error }) => { if (error) throw error; })
        );

        await Promise.all(upserts);
    },

    async addResume(profile: ResumeProfile) {
        const existing = await this.getResumes();
        let updated: ResumeProfile[];

        const masterIsEmpty = existing.length === 0 || (existing.length === 1 && existing[0].blocks.length === 0);
        if (masterIsEmpty) {
            // Fill the empty profile in place so its row is reused, not orphaned.
            const master = existing[0] ?? DEFAULT_PROFILE;
            updated = [{ ...master, name: profile.name, blocks: profile.blocks, importRevision: (master.importRevision || 0) + 1 }];
        } else {
            const master = existing[0];
            const newBlocks = [...master.blocks];
            profile.blocks.forEach(newBlock => {
                const matchIndex = newBlocks.findIndex(b => areBlocksEqual(b, newBlock));
                if (matchIndex !== -1) {
                    const existingBlock = newBlocks[matchIndex];
                    const seen = new Set<string>();
                    const combinedBullets = [...existingBlock.bullets, ...newBlock.bullets].filter(b => {
                        const key = b.trim().toLowerCase();
                        if (!key || seen.has(key)) return false;
                        seen.add(key);
                        return true;
                    });
                    newBlocks[matchIndex] = {
                        ...existingBlock,
                        bullets: combinedBullets,
                        dateRange: existingBlock.dateRange || newBlock.dateRange
                    };
                } else {
                    newBlocks.push(newBlock);
                }
            });
            updated = [{ ...master, blocks: newBlocks, importRevision: (master.importRevision || 0) + 1 }, ...existing.slice(1)];
        }

        await this.saveResumes(updated);
        return updated;
    }
};
