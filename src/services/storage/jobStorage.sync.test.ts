import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useNotionApplications } from '../../modules/job/hooks/useNotionApplications';
import type { JobAnalysis, SavedJob } from '../../types';

type Row = Record<string, unknown>;
// A small stand-in for the browser's store and the jobs table. Like the real table it honours
// every filter, and it keeps microseconds.
const db = vi.hoisted(() => ({
    vault: null as unknown, user: 'me' as string | undefined, rows: [] as Row[], offline: false, writes: [] as Row[],
    beforeUpdate: undefined as undefined | (() => void), beforeRead: undefined as undefined | (() => void | Promise<void>),
}));
const notionRows = vi.hoisted(() => vi.fn());
vi.mock('../notionApplicationsService', () => ({ loadNotionApplications: notionRows }));
vi.mock('./storageCore', () => ({
    getUserId: async () => db.user,
    Vault: {
        getSecure: async () => structuredClone(db.vault),
        setSecure: async (_key: string, value: unknown) => { db.vault = structuredClone(value); },
        modifySecure: async (_key: string, change: (current: unknown) => unknown) => {
            const next = change(structuredClone(db.vault));
            db.vault = structuredClone(next);
            return next;
        },
    },
}));
vi.mock('../../lib/data-client', () => ({
    dataClient: {
        from: () => {
            const filters: [string, unknown][] = [];
            let change: Row | undefined;
            let single = false;
            const run = async () => {
                if (db.offline) return { data: null, error: new Error('offline') };
                const hook = change ? 'beforeUpdate' : 'beforeRead';
                const before = db[hook];
                db[hook] = undefined;
                await before?.();
                const found = db.rows.filter(row => filters.every(([column, value]) => row[column] === value));
                if (change) {
                    const sent = JSON.parse(JSON.stringify(change)) as Row;
                    found.forEach(row => { Object.assign(row, sent); db.writes.push(sent); });
                }
                const data = structuredClone(found);
                return { data: single ? data[0] ?? null : data, error: null };
            };
            const builder = {
                select: () => builder, order: () => builder,
                eq: (column: string, value: unknown) => { filters.push([column, value]); return builder; },
                is: (column: string, value: unknown) => { filters.push([column, value]); return builder; },
                update: (row: Row) => { change = row; return builder; },
                insert: async (row: Row) => { db.rows.push(JSON.parse(JSON.stringify(row))); return { error: null }; },
                maybeSingle: () => { single = true; return builder; },
                then: (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => run().then(done, failed),
            };
            return builder;
        },
    },
}));

const requirement = { requirement: 'G licence', question: 'Do you hold one?' };
const scored = (score: number, extra: Partial<JobAnalysis> = {}) => ({
    compatibilityScore: score, cleanedDescription: 'Plan routes', questions: [requirement],
    distilledJob: { roleTitle: 'Planner', companyName: 'Metro', applicationDeadline: null, keySkills: [], coreResponsibilities: [] }, ...extra,
}) as JobAnalysis;
let tick = 0;
/** What Claude does through the MCP server: changes the row itself. */
const claude = (change: Row) => { Object.assign(db.rows[0], change, { updated_at: `2026-01-02T00:00:00.${String(++tick).padStart(6, '0')}+00:00` }); };
const claudeSaves = {
    analysis: scored(91, {
        questions: [{ ...requirement, answerId: 'a1' }], reaction: { verdict: 'like', at: 1 }, interest: { level: 'high', reason: 'Transit' },
        matches: [{ requirement: 'G licence', strength: 'partial', proof: [{ type: 'story', id: 's1' }] }],
        tailored: { summary: 'New summary', bullets: { a: ['Claude A'] } },
    }),
    fit_score: 91, cover_letter: "Claude's letter",
};

let JobStorage: typeof import('./jobStorage').JobStorage;
const row = () => db.rows[0] as Row & { analysis: JobAnalysis };
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const load = async () => (await JobStorage.getJobs())[0];
const reload = async () => { vi.resetModules(); ({ JobStorage } = await import('./jobStorage')); return load(); };

beforeEach(async () => {
    Object.assign(db, { vault: null, user: 'me', offline: false, writes: [], beforeUpdate: undefined, beforeRead: undefined });
    db.rows = [{
        id: '1', user_id: 'me', job_title: 'Planner', company: 'Metro', original_text: 'Plan routes', status: 'saved', resume_id: 'r',
        analysis: scored(60), fit_score: 60, cover_letter: 'Old letter', date_added: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00.123456+00:00',
    }];
    vi.resetModules();
    ({ JobStorage } = await import('./jobStorage'));
});

it('keeps everything Claude saved when an old tab changes the status', async () => {
    const job = await load();
    claude(claudeSaves);
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(row()).toMatchObject({ ...claudeSaves, status: 'applied' });
    expect(Object.keys(db.writes[0]).sort()).toEqual(['status', 'updated_at']);
});

it('keeps both when Claude saves between the read and the write', async () => {
    const job = await load();
    db.beforeUpdate = () => claude(claudeSaves);
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(row()).toMatchObject({ ...claudeSaves, status: 'applied' });
});

it('still keeps them after the job list was read again for something else', async () => {
    const job = await load();
    claude(claudeSaves);
    await JobStorage.getJobs();
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(row()).toMatchObject({ ...claudeSaves, status: 'applied' });
});

it('does not send an earlier edit again over a newer change to the same thing', async () => {
    const job = { ...await load(), status: 'applied' as const };
    await JobStorage.updateJob(job);
    await settle();
    claude({ status: 'interview' });
    await JobStorage.updateJob({ ...job, coverLetter: 'My letter' });
    await settle();
    expect(row()).toMatchObject({ status: 'interview', cover_letter: 'My letter' });
});

it('saves quick edits in order, including back to the first value', async () => {
    const job = await load();
    void JobStorage.updateJob({ ...job, status: 'applied', coverLetter: 'Draft 1' });
    void JobStorage.updateJob({ ...job, status: 'applied', coverLetter: 'Draft 2' });
    await JobStorage.updateJob({ ...job, coverLetter: 'Old letter' });
    await settle();
    expect(row()).toMatchObject({ status: 'saved', cover_letter: 'Old letter' });
    expect(await reload()).toMatchObject({ status: 'saved', coverLetter: 'Old letter' });
});

it('sends an edit made while an earlier one was being written', async () => {
    const job = await load();
    const applied = { ...job, status: 'applied' as const };
    db.beforeUpdate = () => { void JobStorage.updateJob({ ...applied, coverLetter: 'Second edit' }); };
    await JobStorage.updateJob(applied);
    await settle();
    expect(row()).toMatchObject({ status: 'applied', cover_letter: 'Second edit' });
});

it("keeps Claude's save and an edit that failed to send, after a reload", async () => {
    const job = await load();
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    db.offline = true;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    db.offline = false;
    claude(claudeSaves);
    expect(await reload()).toMatchObject({ status: 'applied', coverLetter: "Claude's letter", analysis: { compatibilityScore: 91 } });
    await settle();
    expect(row()).toMatchObject({ ...claudeSaves, status: 'applied' });
});

it('keeps an edit made while the list was loading', async () => {
    const job = await load();
    db.beforeRead = async () => { await JobStorage.updateJob({ ...job, status: 'applied' }); };
    expect(await load()).toMatchObject({ status: 'applied' });
    await settle();
    expect(row().status).toBe('applied');
});

it("does not replace Claude's newer score with one the old tab worked out for the same posting", async () => {
    const job = await load();
    claude(claudeSaves);
    await JobStorage.updateJob({ ...job, analysis: scored(70) });
    await settle();
    expect(row()).toMatchObject(claudeSaves);
});

it('saves a new score for a changed posting, with the answers Claude linked meanwhile', async () => {
    const job = await load();
    claude({ analysis: scored(60, { questions: [{ ...requirement, answerId: 'a1' }] }) });
    await JobStorage.updateJob({ ...job, description: 'New posting', analysis: scored(70, { cleanedDescription: 'New posting' }) });
    await settle();
    expect(row()).toMatchObject({ fit_score: 70, original_text: 'New posting', analysis: { compatibilityScore: 70, questions: [{ answerId: 'a1' }] } });
});

it('merges tailored entries one by one', async () => {
    const job = await load();
    claude(claudeSaves);
    await JobStorage.patchJob(job, current => ({ tailoredResumes: { ...current.tailoredResumes, b: ['Mine B'] } }));
    await settle();
    expect(row().analysis.tailored).toMatchObject({ summary: 'New summary', bullets: { a: ['Claude A'], b: ['Mine B'] } });
});

it("lets the user's own edit win when both changed the letter, and drops the other letter's review", async () => {
    const job = await load();
    claude({ ...claudeSaves, cover_letter_critique: { decision: 'Strong' } });
    await JobStorage.updateJob({ ...job, coverLetter: 'My letter' });
    await settle();
    expect(row()).toMatchObject({ cover_letter: 'My letter', cover_letter_critique: null, fit_score: 91 });
});

it('gives up without losing the edit when the row never stops changing', async () => {
    const job = await load();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const again = () => { claude({}); db.beforeUpdate = again; };
    db.beforeUpdate = again;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
    db.beforeUpdate = undefined;
    expect(await reload()).toMatchObject({ status: 'applied' });
    await settle();
    expect(row().status).toBe('applied');
});

it('saves only in this browser when signed out', async () => {
    const job = { id: '2', position: 'Planner', status: 'saved', dateAdded: 1 } as SavedJob;
    db.user = undefined;
    db.vault = [job];
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(db.vault).toEqual([{ ...job, status: 'applied', updatedAt: expect.any(Number) }]);
    expect(db.writes).toEqual([]);
});

it.each([['stays failed', false, 'error'], ['gives way to a score Claude saved meanwhile', true, 'saved']])('a first analysis that failed %s after a reload', async (_name, claudeScores, status) => {
    db.rows = [];
    const job = { id: '1', position: 'Planner', company: 'Metro', description: 'Plan routes', resumeId: 'r', status: 'analyzing', dateAdded: 1, updatedAt: 1 } as SavedJob;
    await JobStorage.addJob(job);
    await settle();
    if (claudeScores) claude(claudeSaves);
    await JobStorage.updateJob({ ...job, status: 'error' });
    await settle();
    expect(row()).toMatchObject({ status, ...(claudeScores && claudeSaves) });
    expect((await reload()).status).toBe(status);
});

/** The same account in a browser that has never opened the app. */
const otherBrowser = async () => { db.vault = null; return reload(); };

it('shows a context note in every browser, and keeps it out of the analysis', async () => {
    const job = await load();
    await JobStorage.updateJob({ ...job, contextNotes: 'Mention the move' });
    await settle();
    expect(row().analysis).toMatchObject({ compatibilityScore: 60, contextNotes: 'Mention the move' });
    expect(await otherBrowser()).toMatchObject({ contextNotes: 'Mention the move', analysis: job.analysis });
    expect((await load()).analysis).not.toHaveProperty('contextNotes');
});

it('keeps a note cleared, also in a browser that still has the old one', async () => {
    await JobStorage.updateJob({ ...await load(), contextNotes: 'Mention the move' });
    await settle();
    const stale = structuredClone(db.vault);
    await JobStorage.updateJob({ ...await load(), contextNotes: '' });
    await settle();
    db.vault = stale;
    expect((await reload()).contextNotes).toBe('');
    await settle();
    expect(row().analysis.contextNotes).toBe('');
});

it.each([
    ['was already in step', null, 0], ['is older than the database copy', null, -60_000],
    ['has another edit waiting', 'edit', 0], ['is from before edits were tracked', undefined, 60_000],
])('sends up a note only this browser has when its copy %s', async (_name, unsaved, age) => {
    const job = await load();
    const noted = { ...job, contextNotes: 'Mention the move', updatedAt: job.updatedAt! + age };
    db.vault = [{ ...noted, _synced: true, ...(unsaved === 'edit' ? { status: 'applied', _unsavedFrom: noted } : unsaved === null && { _unsavedFrom: null }) }];
    claude({ cover_letter: "Claude's letter", ...(age > 0 && { updated_at: '2026-01-01T00:00:00+00:00' }) });
    expect((await reload()).contextNotes).toBe('Mention the move');
    await settle();
    expect(row()).toMatchObject({ status: unsaved === 'edit' ? 'applied' : 'saved', analysis: { compatibilityScore: 60, contextNotes: 'Mention the move' } });
    expect((await otherBrowser()).contextNotes).toBe('Mention the move');
});

it('keeps a note from another browser when this one has an older copy without it', async () => {
    const job = await load();
    db.vault = [{ ...job, status: 'applied', updatedAt: Date.now(), _synced: true }];
    claude({ analysis: { ...scored(60), contextNotes: 'From elsewhere' } });
    expect(await reload()).toMatchObject({ status: 'applied', contextNotes: 'From elsewhere' });
    await settle();
    expect(row()).toMatchObject({ status: 'applied', analysis: { contextNotes: 'From elsewhere' } });
});

it.each([['a score', claudeSaves, 'Mine'], ['another note', { analysis: { ...scored(60), contextNotes: 'Theirs' } }, 'Mine']])('keeps the note typed here and %s saved elsewhere meanwhile', async (_name, change, note) => {
    const job = await load();
    claude(change);
    await JobStorage.updateJob({ ...job, contextNotes: 'Mine' });
    await settle();
    expect(row()).toMatchObject({ ...change, analysis: { ...change.analysis, contextNotes: note } });
});

it('keeps notes on a job with no analysis yet, without making it look analysed', async () => {
    db.rows[0].analysis = null;
    await JobStorage.updateJob({ ...await load(), contextNotes: 'Mention the move' });
    await settle();
    expect(row().analysis).toEqual({ contextNotes: 'Mention the move' });
    const job = await otherBrowser();
    expect(job).toMatchObject({ contextNotes: 'Mention the move' });
    expect(job.analysis).toBeUndefined();
});

it('never writes a status from Notion to the database', async () => {
    const url = 'https://jobs.example/?jobId=1';
    db.rows[0].url = url;
    notionRows.mockResolvedValue([{ url, pageUrl: 'https://notion.example/page', status: 'Submitted', submitted: '2026-01-05', interview: null, decision: null }]);
    const job = await load();
    const jobs = [job];
    const { result } = renderHook(() => useNotionApplications('me', jobs));
    await waitFor(() => expect(result.current.notionApplications.get('1')?.status).toBe('Submitted'));
    expect(job.status).toBe('saved');

    await JobStorage.updateJob({ ...job, coverLetter: 'Edited here' });
    await settle();
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]).not.toHaveProperty('status');
    expect(row().status).toBe('saved');
});

const damaged = { compatibilityScore: 60, analysisVersion: 1, strengths: 'SQL', weaknesses: null, unknown: { kept: true } };

it('shows a job with damaged analysis without changing what is stored', async () => {
    db.rows[0].analysis = structuredClone(damaged);
    const before = structuredClone(db.rows[0]);
    const job = await load();
    expect(job.analysis).toMatchObject({
        compatibilityScore: 60, strengths: ['SQL'], weaknesses: [],
        distilledJob: { roleTitle: 'Planner', companyName: 'Metro', keySkills: [], coreResponsibilities: [] },
    });
    await JobStorage.getJobs();
    await settle();
    expect(db.writes).toEqual([]);
    expect(db.rows[0]).toEqual(before);
});

it('keeps damaged analysis as it is stored when something else is edited', async () => {
    db.rows[0].analysis = structuredClone(damaged);
    const job = await load();
    await JobStorage.updateJob({ ...job, status: 'applied' });
    // What tailoring does: the patched job goes on screen, and is saved again from there.
    const patched = await JobStorage.patchJob(job, () => ({ coverLetter: 'My letter' }));
    expect(patched.analysis?.strengths).toEqual(['SQL']);
    await JobStorage.updateJob(patched);
    await settle();
    expect(row()).toMatchObject({ status: 'applied', cover_letter: 'My letter', analysis: damaged });
    expect(db.writes.some(write => 'analysis' in write)).toBe(false);
});

it('keeps damaged analysis as it is stored when edited while signed out', async () => {
    db.user = undefined;
    db.vault = [{ id: '9', company: 'Metro', position: 'Planner', description: 'Plan', resumeId: 'r', dateAdded: 1, updatedAt: 1, status: 'saved', analysis: damaged }];
    const job = await load();
    await JobStorage.updateJob({ ...job, status: 'applied' });
    expect((db.vault as SavedJob[])[0]).toMatchObject({ status: 'applied' });
    expect((db.vault as SavedJob[])[0].analysis).toEqual(damaged);
});

it.each(['saved', 'error'] as const)('replaces damaged analysis with a new score, from status %s', async status => {
    Object.assign(db.rows[0], { status, analysis: { ...damaged, cleanedDescription: 'Plan routes' } });
    const job = await load();
    await JobStorage.updateJob({ ...job, status: 'saved', analysis: scored(90) });
    await settle();
    expect(row()).toMatchObject({ status: 'saved', fit_score: 90, analysis: { compatibilityScore: 90, distilledJob: scored(90).distilledJob } });
    expect(row().analysis).not.toHaveProperty('strengths');
    expect((await reload()).analysis?.compatibilityScore).toBe(90);
});

it("keeps Claude's newer score over one the app made from damaged analysis", async () => {
    db.rows[0].analysis = { ...damaged, cleanedDescription: 'Plan routes' };
    const job = await load();
    claude(claudeSaves);
    await JobStorage.updateJob({ ...job, analysis: scored(70) });
    await settle();
    expect(row().analysis.compatibilityScore).toBe(91);
});
