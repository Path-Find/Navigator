import { dataClient } from '../../lib/data-client';
import { getUserId, invalidateUserIdCache, areBlocksEqual } from './storageCore';
import { toSafeBlocks } from './blockUtils';
import { withTimeout } from '../../utils/promiseUtils';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { ExperienceBlock, ResumeProfile } from '../../types';

const DEFAULT_PROFILE: ResumeProfile = { id: 'primary', name: 'Primary Experience', blocks: [] };

/** Nothing in the app edits exact dates, so the stored ones are always right. */
const withStoredDates = (block: ExperienceBlock, stored?: ExperienceBlock): ExperienceBlock => stored ? {
    ...block,
    start: stored.start,
    end: stored.end,
    startApproximate: stored.startApproximate,
    endApproximate: stored.endApproximate,
} : block;

/** Entries this tab did not touch follow the stored copy; entries it changed win. */
const mergeBlocks = (next: ResumeProfile, loaded: ResumeProfile, stored: ResumeProfile): ResumeProfile['blocks'] => {
    const loadedById = new Map((loaded.blocks ?? []).map(block => [block.id, block]));
    const storedById = new Map((stored.blocks ?? []).map(block => [block.id, block]));
    const nextIds = new Set((next.blocks ?? []).map(block => block.id));
    const kept = (next.blocks ?? []).flatMap(block => {
        const before = loadedById.get(block.id);
        const current = storedById.get(block.id);
        if (!before || JSON.stringify(before) !== JSON.stringify(block)) return [withStoredDates(block, current)];
        return current ? [current] : [];
    });
    const addedOutside = (stored.blocks ?? []).filter(block => !loadedById.has(block.id) && !nextIds.has(block.id));
    return [...kept, ...addedOutside];
};

/** This tab's items, minus those removed elsewhere, with those added or changed elsewhere. */
const mergeList = <T extends { id: string }>(tab: T[] = [], loaded: T[] = [], stored: T[] = []): T[] => {
    const loadedById = new Map(loaded.map(item => [item.id, item]));
    const storedById = new Map(stored.map(item => [item.id, item]));
    return [
        ...tab.flatMap(item => {
            const before = loadedById.get(item.id);
            const current = storedById.get(item.id);
            if (!before) return [item];
            if (!current) return [];
            return [JSON.stringify(before) === JSON.stringify(item) ? current : item];
        }),
        ...stored.filter(item => !loadedById.has(item.id) && !tab.some(({ id }) => id === item.id)),
    ];
};

/**
 * The profile can also change outside this tab: Claude edits resume entries, facts, stories
 * and form answers through the MCP server. Keep those changes when saving what this tab changed.
 */
const keepOutsideChanges = (tab: ResumeProfile, loaded?: ResumeProfile, stored?: ResumeProfile): ResumeProfile => {
    if (!loaded || !stored) return tab;
    const answers = mergeList(tab.formAnswers ?? [], loaded.formAnswers ?? [], stored.formAnswers ?? []);
    const next = {
        ...tab,
        // Nothing in the app edits contact details, so the stored copy is always right.
        contact: stored.contact,
        formAnswers: answers.length > 0 ? answers : undefined,
        blocks: mergeBlocks(tab, loaded, stored),
    };
    if (JSON.stringify(next.candidateProfile) === JSON.stringify(loaded.candidateProfile)) {
        return { ...next, candidateProfile: stored.candidateProfile };
    }
    const facts = mergeList(tab.candidateProfile?.facts, loaded.candidateProfile?.facts, stored.candidateProfile?.facts);
    const stories = mergeList(tab.candidateProfile?.stories, loaded.candidateProfile?.stories, stored.candidateProfile?.stories);
    if (!next.candidateProfile && facts.length === 0 && stories.length === 0) return next;
    return { ...next, candidateProfile: { signals: [], ...next.candidateProfile, facts, stories } };
};

/**
 * Throws when there is no session, or it could not be read: a save must not look done then.
 * Saves wait for each other, so nothing here may wait forever.
 */
const requireUserId = async (): Promise<string> => {
    let userId = await withTimeout(getUserId());
    if (!userId) {
        // A missing ID is remembered for a few seconds, which would also fail a retry right after signing in.
        invalidateUserIdCache();
        userId = await withTimeout(getUserId());
    }
    if (!userId) throw new Error(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    return userId;
};

/** The profiles in the database, or an empty list when there are none yet. */
const readStored = async (userId: string): Promise<ResumeProfile[]> => {
    const { data, error } = await withTimeout(dataClient
        .from('resumes')
        .select('profile_id, content')
        .eq('user_id', userId)
        .order('profile_id'));

    // Never answer a failed read with a blank profile: callers would save it
    // back over the real one.
    if (error) throw new Error(`Failed to fetch resumes: ${error.message}`);

    return (data ?? []).map(row => {
        const p = (typeof row.content === 'string' ? JSON.parse(row.content) : row.content) as ResumeProfile;
        return { ...p, blocks: toSafeBlocks(p.blocks) };
    });
};

const write = async (userId: string, resumes: ResumeProfile[]) => {
    const updatedAt = Date.now();
    await Promise.all(resumes.map(resume => {
        const profile = { ...resume, updatedAt };
        return withTimeout(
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
        ).then(({ error }) => { if (error) throw error; });
    }));
};

export const ResumeStorage = {
    /**
     * Signed-out visitors get a blank profile. Pass `signedIn` when someone is signed in, so a
     * session that can't be read throws instead of passing off the blank profile as theirs.
     */
    async getResumes(signedIn = false): Promise<ResumeProfile[]> {
        const userId = signedIn ? await requireUserId() : await getUserId();
        const stored = userId ? await readStored(userId) : [];
        return stored.length > 0 ? stored : [{ ...DEFAULT_PROFILE }];
    },

    /**
     * Writes the given profiles. Profiles that are not in the list are left alone.
     * Pass the profiles as this tab last loaded or saved them to keep changes made elsewhere since then.
     * Throws when nobody is signed in.
     */
    async saveResumes(resumes: ResumeProfile[], loaded: ResumeProfile[] = []) {
        const userId = await requireUserId();
        const stored = loaded.length > 0 ? await readStored(userId) : [];
        await write(userId, resumes.map(resume =>
            keepOutsideChanges(resume, loaded.find(r => r.id === resume.id), stored.find(r => r.id === resume.id))
        ));
    },

    async addResume(profile: ResumeProfile) {
        const userId = await requireUserId();
        const existing = await readStored(userId);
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

        await write(userId, updated);
        return updated;
    }
};
