import { dataClient } from '../../lib/data-client';
import { getUserId, invalidateUserIdCache, areBlocksEqual } from './storageCore';
import { toSafeBlocks } from './blockUtils';
import { withTimeout } from '../../utils/promiseUtils';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import { sameValue } from './jobMerge';
import type { CandidateProfileContext, ExperienceBlock, ResumeProfile } from '../../types';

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
const mergeList = <T>(keyOf: (item: T) => string, ...lists: [tab?: T[] | null, loaded?: T[] | null, stored?: T[] | null]): T[] => {
    // A stored list can be null, not only missing.
    const [tab, loaded, stored] = [lists[0] ?? [], lists[1] ?? [], lists[2] ?? []];
    const loadedByKey = new Map(loaded.map(item => [keyOf(item), item]));
    const storedByKey = new Map(stored.map(item => [keyOf(item), item]));
    const tabKeys = new Set(tab.map(keyOf));
    return [
        ...tab.flatMap(item => {
            const before = loadedByKey.get(keyOf(item));
            const current = storedByKey.get(keyOf(item));
            if (!before) return [item];
            if (!current) return [];
            return [JSON.stringify(before) === JSON.stringify(item) ? current : item];
        }),
        ...stored.filter(item => !loadedByKey.has(keyOf(item)) && !tabKeys.has(keyOf(item))),
    ];
};
const byId = (item: { id: string }) => item.id;
// There is one signal and one insight per key, and replacing one gives it a new ID.
const byKey = (item: { key: string }) => item.key;

/** Each field as this tab changed it, or else as it is stored. */
const mergeFields = <T extends object>(tab: T, loaded: T, stored: T): T => Object.fromEntries(
    ([...new Set([stored, tab, loaded].flatMap(Object.keys))] as (keyof T)[])
        .map(key => [key, sameValue(tab[key], loaded[key]) ? stored[key] : tab[key]])
) as T;

const mergeCandidateProfile = (
    tab: ResumeProfile['candidateProfile'], loaded: ResumeProfile['candidateProfile'], stored: ResumeProfile['candidateProfile']
): ResumeProfile['candidateProfile'] => {
    if (sameValue(tab, loaded)) return stored;
    const merged = {
        ...mergeFields<Partial<CandidateProfileContext>>(tab ?? {}, loaded ?? {}, stored ?? {}),
        signals: mergeList(byKey, tab?.signals, loaded?.signals, stored?.signals),
        stories: mergeList(byId, tab?.stories, loaded?.stories, stored?.stories),
        facts: mergeList(byId, tab?.facts, loaded?.facts, stored?.facts),
        insights: mergeList(byKey, tab?.insights, loaded?.insights, stored?.insights),
        currentBlockIds: mergeList(id => id, tab?.currentBlockIds, loaded?.currentBlockIds, stored?.currentBlockIds),
    };
    const isEmpty = Object.values(merged).every(value => value == null || (Array.isArray(value) && value.length === 0));
    return !tab && isEmpty ? undefined : merged;
};

/**
 * The profile can also change outside this tab: in another tab, or by Claude through the MCP
 * server. Keep those changes when saving what this tab changed.
 */
const keepOutsideChanges = (tab: ResumeProfile, loaded?: ResumeProfile, stored?: ResumeProfile): ResumeProfile => {
    if (!loaded || !stored) return tab;
    const answers = mergeList(byId, tab.formAnswers, loaded.formAnswers, stored.formAnswers);
    const suggestions = mergeList(byId, tab.suggestedUpdates, loaded.suggestedUpdates, stored.suggestedUpdates);
    return {
        ...mergeFields(tab, loaded, stored),
        // Nothing in the app edits contact details, so the stored copy is always right.
        contact: stored.contact,
        formAnswers: answers.length > 0 ? answers : undefined,
        suggestedUpdates: suggestions.length > 0 ? suggestions : undefined,
        blocks: mergeBlocks(tab, loaded, stored),
        candidateProfile: mergeCandidateProfile(tab.candidateProfile, loaded.candidateProfile, stored.candidateProfile),
    };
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
