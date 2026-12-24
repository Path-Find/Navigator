import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Course, Transcript } from '../../modules/grad/types';

/** The one database row, and the browser whose copy is in use. */
const db = vi.hoisted(() => ({
    row: null as null | { id: string; content: unknown; updated_at: string },
    down: false,
    writes: 0,
    version: 0,
    beforeWrite: null as null | (() => void),
    beforeRead: null as null | (() => Promise<void>),
}));
const session = vi.hoisted(() => ({ id: 'user' as string | undefined }));
const browser = vi.hoisted(() => ({ cache: new Map<string, string>() }));

vi.mock('./storageCore', () => {
    const read = (key: string) => browser.cache.has(key) ? JSON.parse(browser.cache.get(key)!) : null;
    const write = (key: string, value: unknown) => { browser.cache.set(key, JSON.stringify(value)); };
    return {
        getUserId: async () => session.id,
        Vault: {
            getSecure: async (key: string) => read(key),
            setSecure: async (key: string, value: unknown) => write(key, value),
            // The real vault runs these one at a time, so this one does it all in one step.
            modifySecure: async (key: string, change: (current: unknown) => unknown) => {
                const value = change(read(key));
                write(key, value);
                return value;
            },
        },
    };
});

vi.mock('../../lib/data-client', () => {
    // jsonb doesn't keep the order of keys.
    const reorder = (value: unknown): unknown => Array.isArray(value) ? value.map(reorder)
        : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reorder(item)]))
            : value;
    const from = () => {
        const filters: Record<string, unknown> = {};
        let change: { kind: 'insert' | 'update'; values: { content: unknown; updated_at: string } } | null = null;
        const run = async () => {
            if (db.down) return { data: null, error: new Error('offline') };
            if (!change) {
                const data = db.row && JSON.parse(JSON.stringify({ ...db.row, content: reorder(db.row.content) }));
                await db.beforeRead?.();
                return { data, error: null };
            }
            const before = db.beforeWrite;
            db.beforeWrite = null;
            before?.();
            if (change.kind === 'update' && (!db.row || filters.updated_at !== db.row.updated_at)) return { data: [], error: null };
            if (change.kind === 'insert' && db.row) return { data: null, error: Object.assign(new Error('duplicate'), { code: '23505' }) };
            db.writes += 1;
            db.row = { id: db.row?.id ?? 'row', content: JSON.parse(JSON.stringify(change.values.content)), updated_at: change.values.updated_at };
            return { data: [{ id: db.row.id }], error: null };
        };
        const query = {
            select: () => query,
            order: () => query,
            limit: () => query,
            maybeSingle: () => query,
            eq: (column: string, value: unknown) => { filters[column] = value; return query; },
            is: (column: string, value: unknown) => { filters[column] = value; return query; },
            insert: (values: { content: unknown; updated_at: string }) => { change = { kind: 'insert', values }; return query; },
            update: (values: { content: unknown; updated_at: string }) => { change = { kind: 'update', values }; return query; },
            then: (done: (r: unknown) => unknown, failed?: (e: unknown) => unknown) => run().then(done, failed),
        };
        return query;
    };
    return { dataClient: { from } };
});

import { TranscriptStorage } from './transcriptStorage';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

const course = (code: string, more: Partial<Course> = {}): Course => ({ code, title: `${code} title`, grade: '', credits: 3, ...more });
const start = (): Transcript => ({
    id: 't', university: 'Example University', program: 'Planning', dateUploaded: 1000,
    semesters: [
        { term: 'Winter', year: 2025, courses: [course('GEOG 200')] },
        { term: 'Fall', year: 2024, courses: [course('GEOG 100'), course('MATH 100')] },
    ],
});

const devices = new Map<string, Map<string, string>>();
const use = (name: string) => {
    if (!devices.has(name)) devices.set(name, new Map());
    browser.cache = devices.get(name)!;
};
const load = async (): Promise<Transcript> => (await TranscriptStorage.getTranscript())!;
const copy = (transcript: Transcript): Transcript => JSON.parse(JSON.stringify(transcript));
const change = (transcript: Transcript, edit: (draft: Transcript) => void): Transcript => {
    const draft = copy(transcript);
    edit(draft);
    return draft;
};
/** Something else, such as Claude, saves to the row. */
const outside = (edit: (content: Transcript) => void) => {
    const content = change(db.row!.content as Transcript, edit);
    content.dateUploaded += 5000;
    db.row = { id: 'row', content, updated_at: `outside-${db.version += 1}` };
};
const stored = () => db.row!.content as Transcript;
const list = (transcript: Transcript) => transcript.semesters.map(semester =>
    `${semester.term} ${semester.year}: ${semester.courses.map(c => `${c.code}${c.grade ? ` ${c.grade}` : ''}`).join(', ')}`);

beforeEach(() => {
    db.row = { id: 'row', content: start(), updated_at: 'first' };
    db.down = false;
    db.writes = 0;
    db.beforeWrite = null;
    db.beforeRead = null;
    devices.clear();
    use('a');
});

describe('transcript storage', () => {
    it('sends an edit that failed earlier, and says when it still cannot', async () => {
        const tab = await load();
        db.down = true;
        await expect(TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[0].courses[0].grade = 'A'; }), tab)).rejects.toThrow();
        expect(await TranscriptStorage.sendWaitingTranscript()).toBe(false);
        db.down = false;
        expect(await TranscriptStorage.sendWaitingTranscript()).toBe(true);
        expect(list(stored())[0]).toBe('Winter 2025: GEOG 200 A');
        db.down = true;
        expect(await TranscriptStorage.sendWaitingTranscript()).toBe(true);
    });

    it("says when a signed-in person's session can't be read, unless this browser has a copy", async () => {
        session.id = undefined;
        try {
            await expect(TranscriptStorage.getTranscript(true)).rejects.toThrow(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
            expect(await TranscriptStorage.getTranscript()).toBeNull();
            session.id = 'user';
            await load();
            session.id = undefined;
            expect(list((await TranscriptStorage.getTranscript(true))!)).toEqual(list(start()));
        } finally {
            session.id = 'user';
        }
    });

    it("says when the transcript can't be loaded, unless this browser has a copy", async () => {
        db.down = true;
        await expect(TranscriptStorage.getTranscript()).rejects.toThrow(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
        db.down = false;
        await load();
        db.down = true;
        expect(list(await load())).toEqual(list(start()));
        db.down = false;
        db.row = null;
        use('b');
        expect(await TranscriptStorage.getTranscript()).toBeNull();
    });

    it('brings an edit on one device to another', async () => {
        await load();
        use('b');
        const onB = await load();
        await TranscriptStorage.saveTranscript(change(onB, d => { d.semesters[0].courses[0].grade = 'A'; }), onB);
        use('a');
        expect(list(await load())[0]).toBe('Winter 2025: GEOG 200 A');
    });

    it('takes the database copy over an old cache with the same date', async () => {
        browser.cache.set('NAVIGATOR_TRANSCRIPT_CACHE', JSON.stringify(change(start(), d => { d.semesters[0].courses = []; })));
        expect(list(await load())[0]).toBe('Winter 2025: GEOG 200');
        expect(db.writes).toBe(0);
    });

    it('still uploads an old cache that is newer than the database', async () => {
        browser.cache.set('NAVIGATOR_TRANSCRIPT_CACHE', JSON.stringify({ ...start(), program: 'Geography', dateUploaded: 50_000 }));
        expect((await load()).program).toBe('Geography');
        expect(stored().program).toBe('Geography');
    });

    it("keeps courses saved elsewhere when a stale tab saves", async () => {
        const tab = await load();
        outside(d => {
            d.cgpa = 3.5;
            d.semesters[0].courses[0].grade = 'B';
            d.semesters.unshift({ term: 'Summer', year: 2025, courses: [course('PLAN 300')] });
        });
        const saved = await TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[1].courses[0].grade = 'A'; }), tab);
        expect(list(stored())).toEqual(['Summer 2025: PLAN 300', 'Winter 2025: GEOG 200 B', 'Fall 2024: GEOG 100 A, MATH 100']);
        expect(stored().cgpa).toBe(3.5);
        expect(saved).toEqual(stored());
    });

    it('applies a delete and a move to a changed stored copy', async () => {
        const tab = await load();
        outside(d => {
            d.semesters[1].courses[1].grade = 'C';
            d.semesters[1].courses.push(course('PLAN 300'));
        });
        const deleted = change(tab, d => { d.semesters[1].courses.splice(0, 1); });
        await TranscriptStorage.saveTranscript(deleted, tab);
        const moved = change(deleted, d => { d.semesters[0].courses.push(...d.semesters[1].courses.splice(0, 1)); });
        await TranscriptStorage.saveTranscript(moved, deleted);
        expect(list(stored())).toEqual(['Winter 2025: GEOG 200, MATH 100 C', 'Fall 2024: PLAN 300']);
    });

    it('keeps a course added elsewhere to a term deleted here', async () => {
        const tab = await load();
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await TranscriptStorage.saveTranscript(change(tab, d => { d.semesters.splice(1, 1); }), tab);
        expect(list(stored())).toEqual(['Winter 2025: GEOG 200', 'Fall 2024: PLAN 300']);
    });

    it('lands two quick edits', async () => {
        const tab = await load();
        const first = change(tab, d => { d.semesters[0].courses.push(course('NEW 100')); });
        const second = change(first, d => { d.semesters[0].courses.push(course('NEW 100')); });
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await Promise.all([TranscriptStorage.saveTranscript(first, tab), TranscriptStorage.saveTranscript(second, first)]);
        expect(list(stored())).toEqual(['Winter 2025: GEOG 200, NEW 100, NEW 100', 'Fall 2024: GEOG 100, MATH 100, PLAN 300']);
        expect(list(await load())).toEqual(list(stored()));
    });

    it('starts again when the row changes during a save', async () => {
        const tab = await load();
        db.beforeWrite = () => outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[0].courses[0].grade = 'A'; }), tab);
        expect(list(stored())).toEqual(['Winter 2025: GEOG 200 A', 'Fall 2024: GEOG 100, MATH 100, PLAN 300']);
    });

    it('keeps a failed save and uploads it later over newer data', async () => {
        const tab = await load();
        db.down = true;
        const edited = change(tab, d => { d.semesters[0].courses[0].grade = 'A'; });
        await expect(TranscriptStorage.saveTranscript(edited, tab)).rejects.toThrow('offline');
        expect(list(await load())[0]).toBe('Winter 2025: GEOG 200 A');
        db.down = false;
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        const both = ['Winter 2025: GEOG 200 A', 'Fall 2024: GEOG 100, MATH 100, PLAN 300'];
        expect(list(await load())).toEqual(both);
        expect(list(stored())).toEqual(both);
    });

    it('keeps an edit made while a load was waiting', async () => {
        const tab = await load();
        let release = () => {};
        const reading = new Promise<void>(started => {
            db.beforeRead = () => new Promise<void>(done => {
                db.beforeRead = null;
                release = done;
                started();
            });
        });
        const slow = load();
        await reading;
        const saving = TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[0].courses[0].grade = 'A'; }), tab);
        await new Promise(done => setTimeout(done));
        release();
        expect(list(await slow)[0]).toBe('Winter 2025: GEOG 200 A');
        await saving;
        expect(list(stored())[0]).toBe('Winter 2025: GEOG 200 A');
    });

    const upload: Transcript = { id: 'new', university: 'Other University', dateUploaded: 0, semesters: [{ term: 'Fall', year: 2026, courses: [course('ARCH 100')] }] };

    it('replaces the stored copy with an uploaded one', async () => {
        await load();
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await TranscriptStorage.saveTranscript(upload);
        expect(stored()).toEqual({ ...upload, dateUploaded: expect.any(Number) });
    });

    it('does not let a failed upload wipe newer data later', async () => {
        await load();
        db.down = true;
        await expect(TranscriptStorage.saveTranscript(upload)).rejects.toThrow('offline');
        db.down = false;
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await load();
        expect(list(stored())).toEqual(['Fall 2026: ARCH 100', 'Fall 2024: PLAN 300']);
    });

    it('does not collapse courses with the same code', async () => {
        db.row!.content = change(start(), d => { d.semesters[0].courses = [course('NEW 100', { title: 'One' }), course('NEW 100', { title: 'Two' })]; });
        const tab = await load();
        outside(d => { d.semesters[0].courses[0].grade = 'B'; });
        await TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[0].courses[1].grade = 'A'; }), tab);
        expect(stored().semesters[0].courses.map(c => `${c.title} ${c.grade}`)).toEqual(['One B', 'Two A']);
    });

    it('uploads a copy the database never had', async () => {
        db.row = null;
        await TranscriptStorage.saveTranscript(start(), start());
        expect(list(stored())).toEqual(list(start()));
    });

    it('leaves a copy saved meanwhile alone when uploading an unchanged one', async () => {
        outside(d => { d.semesters[1].courses.push(course('PLAN 300')); });
        await TranscriptStorage.saveTranscript(start(), start());
        expect(list(stored())).toEqual(['Winter 2025: GEOG 200', 'Fall 2024: GEOG 100, MATH 100, PLAN 300']);
    });

    describe('with damaged terms or courses', () => {
        const damaged = () => ({
            ...start(), id: null, extra: 'kept', semesters: [
                null,
                { term: 'Winter', year: 2025 },
                { term: null, year: null, courses: null },
                { term: 'Fall', year: 2024, courses: [null, { code: 'GEOG 100', title: null, grade: 85, credits: '3', extra: 'kept' }, course('MATH 100')] },
            ],
        }) as unknown as Transcript;

        it('shows them without changing what is stored', async () => {
            db.row!.content = damaged();
            const tab = await load();
            expect(tab.semesters).toMatchObject([
                { term: 'Winter', year: 2025, courses: [] },
                { term: '', courses: [] },
                { term: 'Fall', courses: [{ code: 'GEOG 100', title: '', grade: '85', credits: 3 }, course('MATH 100')] },
            ]);
            await load();
            expect(db.writes).toBe(0);
            expect(stored()).toEqual(damaged());
        });

        it.each([null, undefined, 'text'])('shows no terms when the list is %j', async semesters => {
            db.row!.content = { ...start(), semesters };
            expect((await load()).semesters).toEqual([]);
            expect(db.writes).toBe(0);
        });

        it('saves an edit to one course and leaves the rest as stored', async () => {
            db.row!.content = damaged();
            const tab = await load();
            const saved = await TranscriptStorage.saveTranscript(change(tab, d => { d.semesters[2].courses[1].grade = 'A'; }), tab);
            expect(saved.semesters[0].courses).toEqual([]);
            const [winter, unnamed, fall] = stored().semesters;
            expect(winter).toEqual({ term: 'Winter', year: 2025 });
            expect(unnamed).toEqual({ term: null, year: null, courses: null });
            expect(fall.courses).toEqual([{ code: 'GEOG 100', title: null, grade: 85, credits: '3', extra: 'kept' }, course('MATH 100', { grade: 'A' })]);
            expect(stored()).toMatchObject({ extra: 'kept' });
        });

        it('can add a term and a course', async () => {
            db.row!.content = damaged();
            const tab = await load();
            await TranscriptStorage.saveTranscript(change(tab, d => {
                d.semesters.unshift({ term: 'Summer', year: 2025, courses: [] });
                d.semesters[1].courses.push(course('GEOG 200'));
            }), tab);
            expect(stored().semesters.find(s => s.term === 'Summer')).toMatchObject({ courses: [] });
            expect(stored().semesters.find(s => s.term === 'Winter')?.courses).toEqual([course('GEOG 200')]);
        });
    });
});
