import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../types';

const db = vi.hoisted(() => ({
    read: { data: [] as unknown[] | null, error: null as { message: string } | null },
    stalled: false,
    upsert: vi.fn(),
    delete: vi.fn(),
}));
vi.mock('./storageCore', async () => ({
    getUserId: vi.fn(),
    invalidateUserIdCache: vi.fn(),
    areBlocksEqual: (await import('./blockUtils')).areBlocksEqual,
}));
vi.mock('../../lib/data-client', () => ({
    dataClient: {
        from: () => ({
            select: () => ({ eq: () => ({ order: () => db.stalled ? new Promise(() => {}) : Promise.resolve(db.read) }) }),
            upsert: db.upsert,
            delete: db.delete,
        }),
    },
}));

import { ResumeStorage } from './resumeStorage';
import { getUserId } from './storageCore';
import { ERROR_MESSAGES, getUserFriendlyError } from '../../utils/errorMessages';

const block = { id: 'b1', type: 'work' as const, title: 'Dev', organization: 'Acme', dateRange: '2020', bullets: ['Built things'], isVisible: true };
const profile = (id: string, extra: Partial<ResumeProfile> = {}): ResumeProfile => ({ id, name: `Profile ${id}`, blocks: [block], ...extra });
const stored = (...profiles: ResumeProfile[]) => { db.read = { data: profiles.map(content => ({ profile_id: content.id, content })), error: null }; };
const written = () => db.upsert.mock.calls.map(([row]) => row.content as ResumeProfile);

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserId).mockResolvedValue('user-1');
    db.stalled = false;
    db.upsert.mockResolvedValue({ error: null });
    stored();
});

describe('getResumes', () => {
    it('gives a blank profile to signed-out and brand-new users', async () => {
        expect(await ResumeStorage.getResumes()).toMatchObject([{ id: 'primary', blocks: [] }]);
        vi.mocked(getUserId).mockResolvedValue(undefined);
        expect(await ResumeStorage.getResumes()).toMatchObject([{ id: 'primary', blocks: [] }]);
    });

    it('throws when the read fails instead of returning a blank profile', async () => {
        db.read = { data: null, error: { message: 'offline' } };
        await expect(ResumeStorage.getResumes()).rejects.toThrow('offline');
    });

    it('makes malformed entries safe to show, and still keeps the others when one is edited', async () => {
        const noBullets = { ...block, id: 'b2', title: 'Chef', bullets: undefined };
        stored(profile('primary', { blocks: [null, noBullets, block] as unknown as ResumeProfile['blocks'] }));
        const loaded = await ResumeStorage.getResumes();
        expect(loaded[0].blocks).toEqual([{ ...noBullets, bullets: [] }, block]);
        await ResumeStorage.saveResumes([{ ...loaded[0], blocks: [loaded[0].blocks[0], { ...block, title: 'Lead' }] }], loaded);
        expect(written()[0].blocks.map(b => b.title)).toEqual(['Chef', 'Lead']);
    });
});

describe('damaged profile details', () => {
    const damagedStories = [null, { id: 's' }, { text: 'Led a team', tags: 'lead' }];
    const damaged = () => profile('primary', {
        formAnswers: [null, { id: 'f' }],
        candidateProfile: { signals: null, facts: [null], stories: damagedStories, availability: { city: 'Springfield' }, education: { university: 'Example' } },
    } as unknown as Partial<ResumeProfile>);

    it('are safe to show, with nothing saved', async () => {
        stored(damaged());
        const [loaded] = await ResumeStorage.getResumes();
        expect(loaded.formAnswers).toEqual([{ id: 'f', question: '', answer: '' }]);
        expect(loaded.candidateProfile).toEqual({
            signals: [], facts: [], stories: [{ id: 's', text: '', tags: [] }, { id: 'entry-2', text: 'Led a team', tags: ['lead'] }],
            availability: { city: 'Springfield', relocation: 'depends', startTiming: 'flexible', workArrangements: [], employmentTypes: [] },
            education: { university: 'Example', courses: [] },
        });
        expect(db.upsert).not.toHaveBeenCalled();
    });

    it('stay as stored when only the resume is edited', async () => {
        stored(damaged());
        const loaded = await ResumeStorage.getResumes();
        await ResumeStorage.saveResumes([{ ...loaded[0], blocks: [{ ...block, title: 'Lead' }] }], loaded);
        expect(written()[0]).toMatchObject({ blocks: [{ title: 'Lead' }], formAnswers: damaged().formAnswers, candidateProfile: damaged().candidateProfile });
    });

    it('keep the other entries when one is removed, twice in a row', async () => {
        stored(damaged());
        let loaded = await ResumeStorage.getResumes();
        const remove = async (id: string) => {
            const { candidateProfile } = loaded[0];
            const next = [{ ...loaded[0], candidateProfile: { ...candidateProfile!, stories: candidateProfile!.stories.filter(story => story.id !== id) } }];
            await ResumeStorage.saveResumes(next, loaded);
            stored(written().at(-1)!);
            loaded = next;
        };
        await remove('s');
        expect(written()[0].candidateProfile?.stories).toMatchObject([{ text: 'Led a team' }]);
        expect(written()[0].formAnswers).toEqual(damaged().formAnswers);
        await remove('entry-2');
        expect(written()[1].candidateProfile?.stories).toEqual([]);
    });

    it('are safe to show after an import, and stored as they were', async () => {
        stored(damaged());
        const [result] = await ResumeStorage.addResume(profile('new'));
        expect(result.formAnswers).toEqual([{ id: 'f', question: '', answer: '' }]);
        expect(written()[0].candidateProfile).toEqual(damaged().candidateProfile);
    });
});

describe('saveResumes', () => {
    it('stamps and writes the given profile, and never deletes others', async () => {
        await ResumeStorage.saveResumes([profile('p1')]);
        expect(written()).toEqual([{ ...profile('p1'), updatedAt: expect.any(Number) }]);
        expect(db.delete).not.toHaveBeenCalled();
    });

    it('throws and writes nothing when signed out', async () => {
        vi.mocked(getUserId).mockResolvedValue(undefined);
        await expect(ResumeStorage.saveResumes([profile('p1')])).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(db.upsert).not.toHaveBeenCalled();
    });

    it('throws when the write fails', async () => {
        db.upsert.mockResolvedValue({ error: new Error('denied') });
        await expect(ResumeStorage.saveResumes([profile('p1')])).rejects.toThrow('denied');
    });

    it.each(['session', 'stored resume'])('gives up when reading the %s stalls, so later saves are not blocked', async what => {
        vi.useFakeTimers();
        try {
            if (what === 'session') vi.mocked(getUserId).mockReturnValueOnce(new Promise(() => {}));
            else db.stalled = true;
            const failure = vi.fn();
            void ResumeStorage.saveResumes([profile('p1')], [profile('p1')]).catch(err => failure(getUserFriendlyError(err)));
            await vi.advanceTimersByTimeAsync(11_000);
            expect(failure).toHaveBeenCalledExactlyOnceWith(ERROR_MESSAGES.TIMEOUT_ERROR);
            expect(db.upsert).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('a blank stand-in is never taken for the stored resume', () => {
    const loaded = profile('primary', { blocks: [block, { ...block, id: 'b2', title: 'Chef' }] });
    const edited = { ...loaded, blocks: [{ ...block, title: 'Lead' }, loaded.blocks[1]] };
    const savedTitles = () => written()[0].blocks.map(b => b.title);

    it('when the session drops between reading and writing', async () => {
        stored(loaded);
        vi.mocked(getUserId).mockResolvedValueOnce('user-1').mockResolvedValue(undefined);
        await ResumeStorage.saveResumes([edited], [loaded]);
        expect(savedTitles()).toEqual(['Lead', 'Chef']);
    });

    it('when the database has no resume', async () => {
        await ResumeStorage.saveResumes([edited], [loaded]);
        expect(savedTitles()).toEqual(['Lead', 'Chef']);
    });

    it('when importing without a session', async () => {
        stored(loaded);
        vi.mocked(getUserId).mockResolvedValue(undefined);
        await expect(ResumeStorage.addResume(profile('new'))).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(db.upsert).not.toHaveBeenCalled();
    });
});

describe('addResume', () => {
    it('writes nothing when the stored resume cannot be read', async () => {
        db.read = { data: null, error: { message: 'offline' } };
        await expect(ResumeStorage.addResume(profile('new'))).rejects.toThrow('offline');
        expect(db.upsert).not.toHaveBeenCalled();
    });

    it('fills an empty stored profile in place', async () => {
        stored(profile('primary', { blocks: [], importRevision: 2 }));
        const [result] = await ResumeStorage.addResume(profile('new', { name: 'CV' }));
        expect(result).toMatchObject({ id: 'primary', name: 'CV', blocks: [block], importRevision: 3 });
        expect(written()).toHaveLength(1);
    });

    it('merges new entries, and joins matching ones without repeating bullets', async () => {
        stored(profile('primary'));
        const other = { ...block, id: 'b2', title: 'Chef', organization: 'Cafe', dateRange: '2015' };
        const [result] = await ResumeStorage.addResume(profile('new', { blocks: [{ ...block, bullets: ['built things ', 'New bullet'] }, other] }));
        expect(result.blocks.map(b => b.title)).toEqual(['Dev', 'Chef']);
        expect(result.blocks[0].bullets).toEqual(['Built things', 'New bullet']);
    });
});

describe('changes made outside the open tab', () => {
    const fact = (id: string) => ({ id, category: 'preference' as const, value: id, tags: [], source: 'profile_interview' as const, sourceLabel: '', sourceVersion: '', status: 'confirmed' as const, updatedAt: 1 });
    const withFacts = (...ids: string[]) => profile('p1', { candidateProfile: { signals: [], stories: [], facts: ids.map(fact) } });
    const savedFacts = () => written()[0].candidateProfile?.facts?.map(f => f.id);

    it('keeps contact details Claude set after this tab loaded', async () => {
        const loaded = profile('a');
        stored({ ...loaded, contact: { phone: '555-0100' } });
        await ResumeStorage.saveResumes([{ ...loaded, blocks: [{ ...block, title: 'Lead' }] }], [loaded]);
        expect(written()[0]).toMatchObject({ contact: { phone: '555-0100' }, blocks: [{ title: 'Lead' }] });
    });

    it('follows the form answers and exact dates Claude set or removed, even on an entry edited here', async () => {
        const answer = { id: 'a1', question: 'Notice period?', answer: 'Two weeks', note: 'Example Town only' };
        const dates = { start: '2020-01', startApproximate: true, end: '2020-06-30' };
        const without = profile('p1');
        const withBoth = profile('p1', { formAnswers: [answer], blocks: [{ ...block, ...dates }] });
        const edited = (loaded: ResumeProfile) => ({ ...loaded, blocks: loaded.blocks.map(b => ({ ...b, title: 'Lead' })) });
        const saveOver = async (loaded: ResumeProfile, current: ResumeProfile) => {
            db.upsert.mockClear();
            stored(current);
            await ResumeStorage.saveResumes([edited(loaded)], [loaded]);
            // The database stores JSON, which drops undefined values.
            return JSON.parse(JSON.stringify(written()[0])) as ResumeProfile;
        };
        for (const loaded of [without, withBoth]) {
            expect(await saveOver(loaded, withBoth)).toStrictEqual({ ...edited(withBoth), updatedAt: expect.any(Number) });
            expect(await saveOver(loaded, without)).toStrictEqual({ ...edited(without), updatedAt: expect.any(Number) });
        }
    });

    it('keeps form answers and exact dates through a resume import', async () => {
        const answer = { id: 'a1', question: 'Notice period?', answer: 'Two weeks' };
        stored(profile('primary', { formAnswers: [answer], blocks: [{ ...block, start: '2020-01' }] }));
        await ResumeStorage.addResume(profile('new', { blocks: [{ ...block, id: 'b9', bullets: ['New bullet'] }] }));
        expect(written()[0]).toMatchObject({ formAnswers: [answer], blocks: [{ id: 'b1', start: '2020-01' }] });
    });

    const answer = (id: string, text = id) => ({ id, question: `Question ${id}?`, answer: text });
    const withAnswers = (...formAnswers: ReturnType<typeof answer>[]) => profile('p1', { formAnswers });
    const savedAnswers = () => written()[0].formAnswers;

    it('keeps a form answer edited here, and those Claude changed, added or removed meanwhile', async () => {
        const loaded = withAnswers(answer('mine'), answer('theirs'), answer('forgotten'));
        stored(withAnswers(answer('mine'), answer('theirs', 'Changed by Claude'), answer('added')));
        await ResumeStorage.saveResumes([withAnswers(answer('mine', 'Edited here'), loaded.formAnswers![1], loaded.formAnswers![2])], [loaded]);
        expect(savedAnswers()).toEqual([answer('mine', 'Edited here'), answer('theirs', 'Changed by Claude'), answer('added')]);
    });

    it('keeps a form answer deleted here, without undoing other changes to the list', async () => {
        const loaded = withAnswers(answer('gone'), answer('kept'));
        stored(withAnswers(answer('gone'), answer('kept'), answer('added')));
        await ResumeStorage.saveResumes([withAnswers(loaded.formAnswers![1])], [loaded]);
        expect(savedAnswers()).toEqual([answer('kept'), answer('added')]);
    });

    it('can delete the last form answer', async () => {
        stored(withAnswers(answer('gone')));
        await ResumeStorage.saveResumes([withAnswers()], [withAnswers(answer('gone'))]);
        expect(savedAnswers()).toBeUndefined();
    });

    it('keeps facts Claude added or removed when only the resume was edited', async () => {
        stored(withFacts('kept', 'added'));
        await ResumeStorage.saveResumes([{ ...withFacts('kept', 'forgotten'), blocks: [] }], [withFacts('kept', 'forgotten')]);
        expect(savedFacts()).toEqual(['kept', 'added']);
        expect(written()[0].blocks).toEqual([]);
    });

    it('combines them with facts changed in this tab', async () => {
        stored(withFacts('kept', 'removed-here', 'added'));
        await ResumeStorage.saveResumes([withFacts('kept', 'forgotten', 'new-here')], [withFacts('kept', 'removed-here', 'forgotten')]);
        expect(savedFacts()).toEqual(['kept', 'new-here', 'added']);
    });

    it('does the same for stories, including ones reworded elsewhere', async () => {
        const story = (id: string, text = id) => ({ id, text, tags: [], source: 'profile_interview' as const, approvedAt: 1 });
        const withStories = (...stories: ReturnType<typeof story>[]) => profile('p1', { candidateProfile: { signals: [], stories, facts: [] } });
        stored(withStories(story('kept', 'reworded'), story('removed-here'), story('added')));
        await ResumeStorage.saveResumes([withStories(story('kept'), story('new-here'))], [withStories(story('kept'), story('removed-here'))]);
        expect(written()[0].candidateProfile?.stories.map(s => s.text)).toEqual(['reworded', 'new-here', 'added']);
    });

    it("keeps a story's result, skills and origin through loading and every kind of edit here", async () => {
        const story = { id: 's1', text: 'Mapped stops', tags: ['gis'], source: 'profile_interview' as const, approvedAt: 1, result: 'Fixed 40', skills: ['GIS'], from: { type: 'course' as const, code: 'PLAN 101', term: 'Fall 2024' } };
        const other = { id: 's2', text: 'Led a shift', tags: [], source: 'general_interview' as const, approvedAt: 1 };
        const current = profile('p1', { candidateProfile: { signals: [], stories: [story, other], facts: [] } });
        const context = current.candidateProfile!;
        for (const change of [
            { blocks: [{ ...block, title: 'Lead' }] },
            { blocks: [] },
            { candidateProfile: { ...context, stories: [story] } },
            { candidateProfile: { ...context, stories: [story, other, { ...other, id: 's3' }] } },
            { candidateProfile: { ...context, currentBlockIds: ['b1'] } },
        ]) {
            db.upsert.mockClear();
            stored(current);
            const loaded = await ResumeStorage.getResumes();
            expect(loaded[0].candidateProfile).toEqual(context);
            await ResumeStorage.saveResumes([{ ...loaded[0], ...change }], loaded);
            expect(written()[0].candidateProfile?.stories[0]).toEqual(story);
        }
        await ResumeStorage.addResume(profile('new'));
        expect(written().at(-1)!.candidateProfile?.stories[0]).toEqual(story);
    });

    it('keeps resume entries added or changed elsewhere, and this tab\'s own edits', async () => {
        const entry = (id: string, title = id) => ({ ...block, id, title });
        const loaded = profile('p1', { blocks: [entry('same'), entry('edited-here'), entry('edited-there'), entry('removed-here'), entry('removed-there')] });
        stored(profile('p1', { blocks: [entry('same'), entry('edited-here'), entry('edited-there', 'New title'), entry('removed-here'), entry('added-there')] }));
        await ResumeStorage.saveResumes([{ ...loaded, blocks: [
            entry('same'), entry('edited-here', 'My title'), entry('edited-there'), entry('removed-there'), entry('added-here'),
        ] }], [loaded]);
        expect(written()[0].blocks.map(b => b.title)).toEqual(['same', 'My title', 'New title', 'added-here', 'added-there']);
    });

    describe('in every other profile field', () => {
        type Candidate = NonNullable<ResumeProfile['candidateProfile']>;
        const story = (id: string) => ({ id, text: id, tags: [], source: 'profile_interview' as const, approvedAt: 1 });
        const signal = (id: string, value: string) => ({ id, key: 'career_direction' as const, value, source: 'profile_interview' as const, approvedAt: 1 });
        const insight = (id: string, status: 'confirmed' | 'dismissed') => ({ id, key: 'current_education' as const, value: 'BA', reason: '', source: 'resume' as const, sourceVersion: 'v1', status, updatedAt: 1 });
        const suggestion = (id: string) => ({ id, type: 'add' as const, suggestion: id, impact: '', source: '', dateAdded: 1 });
        const education = (university: string) => ({ university, courses: [], source: 'transcript' as const, sourceVersion: 'v1', capturedAt: 1 });
        const availability = (city: string) => ({ city, relocation: 'depends' as const, workArrangements: [], employmentTypes: [], startTiming: 'flexible' as const, updatedAt: 1 });
        const before: Candidate = {
            signals: [signal('s1', 'Old')], stories: [story('mine')], facts: [], insights: [insight('i1', 'dismissed')],
            availability: availability('Old Town'), education: education('Old University'), currentBlockIds: ['b1'], completedAt: 1,
        };
        const after: Candidate = {
            signals: [signal('s2', 'New')], stories: [story('mine')], facts: [], insights: [insight('i2', 'confirmed')],
            availability: availability('Springfield'), education: education('Example University'), currentBlockIds: ['b2'], completedAt: 2,
        };
        const withCandidate = (candidateProfile?: Candidate) => profile('p1', { candidateProfile });
        const save = async (tab: ResumeProfile, loaded: ResumeProfile, current: ResumeProfile) => {
            stored(current);
            await ResumeStorage.saveResumes([tab], [loaded]);
            return written()[0];
        };

        it('keeps what another tab saved when a story is removed here', async () => {
            const saved = await save(withCandidate({ ...before, stories: [] }), withCandidate(before), withCandidate(after));
            expect(saved.candidateProfile).toEqual({ ...after, stories: [] });
        });

        it('keeps availability saved in another tab when removing the last story here clears the context', async () => {
            const loaded: Candidate = { signals: [], stories: [story('mine')] };
            const saved = await save(withCandidate(), withCandidate(loaded), withCandidate({ ...loaded, availability: availability('Springfield') }));
            expect(saved.candidateProfile).toMatchObject({ stories: [], availability: { city: 'Springfield' } });
        });

        it('keeps what this tab changed, with one signal and one insight per key', async () => {
            const saved = await save(withCandidate(after), withCandidate(before), withCandidate({ ...before, signals: [signal('s3', 'Other')], insights: [insight('i3', 'dismissed')] }));
            expect(saved.candidateProfile).toEqual(after);
        });

        it('can still clear the context, and clear only the saved choices', async () => {
            const only: Candidate = { signals: [], stories: [story('mine')], facts: [] };
            expect((await save(withCandidate(), withCandidate(only), withCandidate(only))).candidateProfile).toBeUndefined();
            db.upsert.mockClear();
            const cleared = { ...before, insights: undefined };
            expect((await save(withCandidate(cleared), withCandidate(before), withCandidate(before))).candidateProfile).toEqual({ ...before, insights: [] });
        });

        it.each(['tab and loaded copy', 'stored copy'])('saves when the lists in the %s are null', async where => {
            const empty = profile('p1', {
                formAnswers: null, suggestedUpdates: null,
                candidateProfile: { signals: null, stories: null, facts: null, insights: null, currentBlockIds: null, availability: null },
            } as unknown as Partial<ResumeProfile>);
            const full = profile('p1', { formAnswers: [answer('a1')], suggestedUpdates: [suggestion('s1')], candidateProfile: before });
            const [loaded, current] = where === 'stored copy' ? [full, empty] : [empty, full];
            const added = { ...loaded, candidateProfile: { ...loaded.candidateProfile!, stories: [...(loaded.candidateProfile!.stories ?? []), story('new')] } };
            const saved = await save(added, loaded, current);
            expect(saved.candidateProfile?.stories.map(({ id }) => id)).toContain('new');
            expect(saved.formAnswers).toEqual(where === 'stored copy' ? undefined : full.formAnswers);

            // Clearing the context still clears it when all that is stored is null.
            db.upsert.mockClear();
            expect((await save(withCandidate(), withCandidate({ signals: [], stories: [story('mine')] }), empty)).candidateProfile).toBeUndefined();
        });

        it('follows a new name, import and suggestions, and a suggestion dismissed here', async () => {
            const loaded = profile('p1', { importRevision: 1, suggestedUpdates: [suggestion('dismissed-here'), suggestion('dismissed-there')] });
            const saved = await save(
                { ...loaded, suggestedUpdates: [suggestion('dismissed-there')] }, loaded,
                { ...loaded, name: 'Renamed', importRevision: 2, suggestedUpdates: [suggestion('dismissed-here'), suggestion('added')] },
            );
            expect(saved).toMatchObject({ name: 'Renamed', importRevision: 2 });
            expect(saved.suggestedUpdates).toEqual([suggestion('added')]);
        });
    });
});
