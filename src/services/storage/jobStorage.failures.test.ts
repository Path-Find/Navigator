import { beforeEach, expect, it, vi } from 'vitest';
import type { SavedJob } from '../../types';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

type Row = Record<string, unknown>;
type Request = 'read' | 'insert' | 'update' | 'delete';
// The jobs table and sign-in are stand-ins; the browser's store is the real one, on a localStorage that can fill up.
const db = vi.hoisted(() => ({
    rows: [] as Row[], user: 'me' as string | undefined, fail: undefined as undefined | ((request: Request, row?: Row) => unknown),
    before: undefined as undefined | ((request: Request) => Promise<void> | void), requests: [] as Request[],
}));
vi.mock('../../lib/auth-client', () => ({
    authClient: { getSession: async () => ({ data: { session: db.user ? { user: { id: db.user } } : null } }) },
}));
vi.mock('../encryptionService', () => {
    let key = '';
    return {
        encryptionService: {
            init: async (seed: string) => { key = seed; }, needsMigration: () => false, isLegacyAvailable: () => false,
            encrypt: async (text: string) => `${key}|${text}`,
            decrypt: async (text: string) => { if (!text.startsWith(`${key}|`)) throw new Error('wrong key'); return text.slice(key.length + 1); },
        },
    };
});
vi.mock('../../lib/data-client', () => ({
    dataClient: {
        from: () => {
            const filters: [string, unknown][] = [];
            let request: Request = 'read';
            let sent: Row = {};
            let single = false;
            const run = async () => {
                db.requests.push(request);
                const matching = () => db.rows.filter(row => filters.every(([column, value]) => row[column] === value));
                // A read answers with what was there when it was sent.
                const read = request === 'read' ? structuredClone(matching()) : null;
                await db.before?.(request);
                const error = db.fail?.(request, sent);
                if (error) return { data: null, error };
                const found = read ?? matching();
                if (request === 'insert') db.rows.push(sent);
                if (request === 'update') found.forEach(row => Object.assign(row, sent));
                if (request === 'delete') db.rows = db.rows.filter(row => !found.includes(row));
                return { data: structuredClone(single ? found[0] ?? null : found), error: null };
            };
            const change = (kind: Request) => (row?: Row) => { request = kind; sent = JSON.parse(JSON.stringify(row ?? {})); return builder; };
            const filter = (column: string, value: unknown) => { filters.push([column, value]); return builder; };
            const builder = {
                select: () => builder, order: () => builder, eq: filter, is: filter,
                insert: change('insert'), update: change('update'), delete: change('delete'),
                maybeSingle: () => { single = true; return builder; },
                then: (done: (value: unknown) => unknown, failed: (error: unknown) => unknown) => run().then(done, failed),
            };
            return builder;
        },
    },
}));

const row = (id: string, extra: Row = {}): Row => ({
    id, user_id: 'me', job_title: `Planner ${id}`, company: 'Example Works', original_text: 'Plan routes', status: 'saved', resume_id: 'primary',
    analysis: null, date_added: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00', ...extra,
});
const newJob = (id: string): SavedJob => ({ id, position: 'Planner', company: 'Example Works', description: 'Plan routes', resumeId: 'primary', status: 'saved', dateAdded: 1 });
const offline = () => new Error('offline');
const settle = () => new Promise(resolve => setTimeout(resolve, 30));

let limit = Infinity;
let messages: string[];
let JobStorage: typeof import('./jobStorage').JobStorage;
/** Opens the app again in the same browser. */
const reopen = async () => {
    vi.resetModules();
    ({ JobStorage } = await import('./jobStorage'));
    (await import('./saveFailures')).onJobSaveFailed(text => messages.push(text));
};

beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(db, { rows: [row('1'), row('2')], user: 'me', fail: undefined, before: undefined, requests: [] });
    limit = Infinity;
    messages = [];
    localStorage.clear();
    const setItem = localStorage.setItem;
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
        if (value.length > limit) throw new DOMException('exceeded the quota', 'QuotaExceededError');
        setItem(key, value);
    });
    await reopen();
});

it('keeps a job deleted when it was still being added', async () => {
    db.rows = [];
    let finishAdding = () => {};
    db.before = request => request === 'insert' ? new Promise<void>(resolve => { finishAdding = resolve; }) : undefined;
    await JobStorage.addJob(newJob('3'));
    await settle();
    const deleting = JobStorage.deleteJob('3');
    await settle();
    finishAdding();
    await deleting;
    await settle();
    expect(db.rows).toEqual([]);
    await reopen();
    expect(await JobStorage.getJobs()).toEqual([]);
});

it('keeps a job deleted when the list was loading meanwhile', async () => {
    await JobStorage.getJobs();
    let finishLoading = () => {};
    let held = false;
    db.before = request => {
        if (request !== 'read' || held) return;
        held = true;
        return new Promise<void>(resolve => { finishLoading = resolve; });
    };
    const loading = JobStorage.getJobs();
    await settle();
    const deleting = JobStorage.deleteJob('1');
    await settle();
    finishLoading();
    await Promise.all([loading, deleting]);
    db.user = undefined;
    await reopen();
    expect((await JobStorage.getJobs()).map(job => job.id)).toEqual(['2']);
});

/** Each job is about 1,000 characters, so only a few fit. */
const fillBrowser = (count: number) => {
    db.rows = Array.from({ length: count }, (_, i) => row(String(i + 1), { original_text: 'Plan routes. '.repeat(60) }));
    limit = 5000;
};

it("shows every job when they don't all fit in the browser", async () => {
    fillBrowser(20);
    expect(await JobStorage.getJobs()).toHaveLength(20);
    expect(localStorage.getItem('navigator_jobs_history')?.length).toBeGreaterThan(limit / 4);
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(20);
});

it('saves, adds and deletes jobs when the browser is full', async () => {
    fillBrowser(20);
    const jobs = await JobStorage.getJobs();
    await JobStorage.updateJob({ ...jobs[15], status: 'applied' });
    await JobStorage.addJob(newJob('21'));
    await JobStorage.deleteJob(jobs[16].id);
    await settle();
    expect(db.rows).toHaveLength(20);
    expect(db.rows.find(r => r.id === jobs[15].id)).toMatchObject({ status: 'applied' });
    expect(db.rows.some(r => r.id === jobs[16].id)).toBe(false);
    expect(db.rows.some(r => r.id === '21')).toBe(true);
});

it('keeps an edit that failed to send, and notes, when the browser is full and the app is reopened', async () => {
    fillBrowser(20);
    const jobs = await JobStorage.getJobs();
    await JobStorage.updateJob({ ...jobs[18], contextNotes: 'Mention the move' });
    await settle();
    db.fail = offline;
    await JobStorage.updateJob({ ...jobs[19], status: 'applied' });
    await settle();
    db.fail = undefined;
    await reopen();
    const again = await JobStorage.getJobs();
    await settle();
    expect(again.find(job => job.id === jobs[19].id)?.status).toBe('applied');
    expect(again.find(job => job.id === jobs[18].id)?.contextNotes).toBe('Mention the move');
    expect(db.rows.find(r => r.id === jobs[19].id)).toMatchObject({ status: 'applied' });
});

it('still sends an edit when the browser can store nothing at all, and earlier ones that failed', async () => {
    limit = 0;
    localStorage.clear();
    const [job] = await JobStorage.getJobs();
    db.fail = offline;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(messages).toEqual([ERROR_MESSAGES.JOB_NOT_KEPT]);
    db.fail = undefined;
    await JobStorage.updateJob({ ...job, status: 'applied', coverLetter: 'My letter' });
    await settle();
    expect(db.rows.find(r => r.id === job.id)).toMatchObject({ status: 'applied', cover_letter: 'My letter' });
});

it('keeps an earlier edit when slow work finishes on a job that did not fit in the browser', async () => {
    fillBrowser(20);
    const jobs = await JobStorage.getJobs();
    await JobStorage.updateJob({ ...jobs[19], status: 'applied' });
    await settle();
    expect(await JobStorage.patchJob(jobs[19], () => ({ coverLetter: 'Letter' }))).toMatchObject({ status: 'applied', coverLetter: 'Letter' });
});

it('keeps an edit that failed to send on a job another tab dropped to make room', async () => {
    const [job] = await JobStorage.getJobs();
    localStorage.removeItem('navigator_jobs_history');
    db.fail = offline;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    db.fail = undefined;
    await reopen();
    await JobStorage.getJobs();
    await settle();
    expect(db.rows.find(r => r.id === job.id)).toMatchObject({ status: 'applied' });
});

it('does not bring a deleted job back when its analysis finishes', async () => {
    const [job] = await JobStorage.getJobs();
    await JobStorage.deleteJob(job.id);
    await JobStorage.updateJob({ ...job, status: 'error' });
    await settle();
    db.user = undefined;
    await reopen();
    expect((await JobStorage.getJobs()).map(j => j.id)).toEqual(['2']);
});

it("loads jobs from the database when this browser's copy can't be read, and can read it from then on", async () => {
    await JobStorage.getJobs();
    localStorage.removeItem('jobfit_vault_seed');
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(2);
    db.user = undefined;
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(2);
});

it("leaves a copy it can't read alone until the database has answered", async () => {
    await JobStorage.getJobs();
    localStorage.setItem('jobfit_vault_seed', 'other');
    const stored = localStorage.getItem('navigator_jobs_history');
    await reopen();
    db.fail = offline;
    await expect(JobStorage.getJobs()).rejects.toThrow(ERROR_MESSAGES.JOBS_NOT_LOADED);
    expect(localStorage.getItem('navigator_jobs_history')).toBe(stored);
});

it('stays readable after another tab signs out and in again', async () => {
    const [job] = await JobStorage.getJobs();
    localStorage.removeItem('jobfit_vault_seed');
    localStorage.removeItem('navigator_jobs_history');
    db.fail = offline;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    db.user = undefined;
    await reopen();
    expect(await JobStorage.getJobs()).toMatchObject([{ id: job.id, status: 'applied' }]);
});

it('says once per outage that changes are not saved', async () => {
    const [first, second] = await JobStorage.getJobs();
    const edit = async (job: SavedJob, coverLetter: string) => { await JobStorage.updateJob({ ...job, coverLetter }); await settle(); };
    db.fail = offline;
    await edit(first, 'One');
    await edit(first, 'Two');
    await edit(second, 'Three');
    await JobStorage.addJob(newJob('3'));
    await settle();
    expect(messages).toEqual([ERROR_MESSAGES.JOB_NOT_SAVED]);
    db.fail = undefined;
    await edit(first, 'Four');
    db.fail = offline;
    await edit(first, 'Five');
    expect(messages).toHaveLength(2);
});

it('says once that the database refuses a job, however often others save', async () => {
    const [first, second] = await JobStorage.getJobs();
    db.fail = (request, sent) => request === 'update' && sent?.cover_letter ? { code: '23514', message: 'refused' } : undefined;
    for (const status of ['applied', 'interview'] as const) {
        await JobStorage.updateJob({ ...first, coverLetter: 'Letter', status });
        await JobStorage.updateJob({ ...second, status });
        await settle();
    }
    expect(messages).toEqual([ERROR_MESSAGES.JOB_NOT_SAVED]);
});

it('says so when the session ended before the edit', async () => {
    const [job] = await JobStorage.getJobs();
    db.user = undefined;
    (await import('./storageCore')).invalidateUserIdCache();
    await JobStorage.updateJob({ ...job, status: 'applied' });
    expect(messages).toEqual([ERROR_MESSAGES.JOB_NOT_SAVED]);
    db.user = 'me';
    await reopen();
    await JobStorage.getJobs();
    await settle();
    expect(db.rows.find(r => r.id === job.id)).toMatchObject({ status: 'applied' });
});

it('sends everything waiting before signing out, including jobs that were never added', async () => {
    const [job] = await JobStorage.getJobs();
    db.fail = offline;
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await JobStorage.addJob(newJob('3'));
    await settle();
    expect(await JobStorage.sendWaitingJobs()).toBeDefined();
    db.fail = undefined;
    expect(await JobStorage.sendWaitingJobs()).toBeUndefined();
    expect(db.rows.find(r => r.id === job.id)).toMatchObject({ status: 'applied' });
    expect(db.rows.some(r => r.id === '3')).toBe(true);
    db.requests = [];
    expect(await JobStorage.sendWaitingJobs()).toBeUndefined();
    expect(db.requests).toEqual([]);
});

it('reports only the job that is refused, and gives up at once when offline', async () => {
    const [first, second] = await JobStorage.getJobs();
    db.fail = offline;
    await JobStorage.updateJob({ ...first, coverLetter: 'Letter' });
    await JobStorage.updateJob({ ...second, status: 'applied' });
    await settle();
    db.requests = [];
    await JobStorage.sendWaitingJobs();
    expect(db.requests).toEqual(['read']);
    db.fail = (request, sent) => request === 'update' && sent?.cover_letter ? { code: '23514', message: 'refused' } : undefined;
    expect(await JobStorage.sendWaitingJobs()).toMatchObject({ id: first.id });
    expect(db.rows.find(r => r.id === second.id)).toMatchObject({ status: 'applied' });
});

it('does not hold up signing out for a job deleted on another device', async () => {
    const [job] = await JobStorage.getJobs();
    db.rows = db.rows.filter(r => r.id !== job.id);
    await JobStorage.updateJob({ ...job, status: 'applied' });
    await settle();
    expect(await JobStorage.sendWaitingJobs()).toBeUndefined();
    expect(db.rows).toHaveLength(1);
});

it("saves a new job without its resume link when that resume isn't in the database", async () => {
    db.fail = (request, sent) => request === 'insert' && sent?.resume_id ? { code: '23503', message: 'no such resume' } : undefined;
    await JobStorage.addJob(newJob('3'));
    await settle();
    expect(db.rows.find(r => r.id === '3')).toMatchObject({ job_title: 'Planner', resume_id: null });
    expect(messages).toEqual([]);
});

it('keeps a newer edit saved by an older version of the app when sending what is waiting', async () => {
    localStorage.setItem('navigator_jobs_history', JSON.stringify([{ ...newJob('1'), coverLetter: 'Newer letter', updatedAt: Date.now() }]));
    await JobStorage.sendWaitingJobs();
    await JobStorage.getJobs();
    await settle();
    expect(db.rows.find(r => r.id === '1')).toMatchObject({ cover_letter: 'Newer letter' });
});

it("doesn't delete a job from the account's list while the session can't be read", async () => {
    await JobStorage.getJobs();
    db.user = undefined;
    await reopen();
    await expect(JobStorage.deleteJob('1')).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    expect((await JobStorage.getJobs()).map(job => job.id)).toContain('1');
    db.user = 'me';
    await JobStorage.deleteJob('1');
    expect(db.rows.map(job => job.id)).toEqual(['2']);
});

it('deletes a job that never reached the account without a session', async () => {
    db.user = undefined;
    await reopen();
    await JobStorage.addJob(newJob('3'));
    await JobStorage.deleteJob('3');
    expect((await JobStorage.getJobs()).map(job => job.id)).not.toContain('3');
});

it('keeps a job that reached the account while its delete was waiting', async () => {
    let finishAdding = () => {};
    db.before = request => request === 'insert' ? new Promise<void>(resolve => { finishAdding = resolve; }) : undefined;
    await JobStorage.addJob(newJob('3'));
    await settle();
    db.user = undefined;
    (await import('./storageCore')).invalidateUserIdCache();
    const deleting = expect(JobStorage.deleteJob('3')).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    await settle();
    finishAdding();
    await deleting;
    expect((await JobStorage.getJobs()).map(job => job.id)).toContain('3');
});

it.each([['offline', offline], ['a missing column', () => ({ code: 'PGRST204', message: 'column not found' })]])("says when jobs can't be loaded (%s), unless this browser has a copy", async (_name, fail) => {
    db.fail = fail;
    await expect(JobStorage.getJobs()).rejects.toThrow(ERROR_MESSAGES.JOBS_NOT_LOADED);
    db.fail = undefined;
    await JobStorage.getJobs();
    db.fail = fail;
    expect(await JobStorage.getJobs()).toHaveLength(2);
});

it("doesn't pass off an unreadable session as having no jobs", async () => {
    db.user = undefined;
    expect(await JobStorage.getJobs()).toEqual([]);
    await expect(JobStorage.getJobs(true)).rejects.toThrow(ERROR_MESSAGES.JOBS_NOT_LOADED);
});

it('shows an empty list when the account has no jobs', async () => {
    db.rows = [];
    expect(await JobStorage.getJobs(true)).toEqual([]);
});

it.each([['a job in the account', '1'], ['a job that was still being added', '3']])('finishes deleting %s when the page closed before that was sent', async (_name, id) => {
    await JobStorage.getJobs();
    db.before = request => request === 'read' ? undefined : new Promise<void>(() => {});
    await JobStorage.addJob(newJob('3'));
    await settle();
    void JobStorage.deleteJob(id);
    db.before = undefined;
    await reopen();
    await JobStorage.sendWaitingJobs();
    expect((await JobStorage.getJobs()).map(job => job.id)).not.toContain(id);
    await settle();
    expect(db.rows.map(job => job.id)).not.toContain(id);
});

it('deletes a job again when its add landed only after the delete', async () => {
    await JobStorage.addJob(newJob('3'));
    await settle();
    await JobStorage.deleteJob('3');
    db.rows.push(row('3'));
    await reopen();
    expect((await JobStorage.getJobs()).map(job => job.id)).toEqual(['1', '2']);
    expect(db.rows.map(job => job.id)).toEqual(['1', '2']);
});

it("never deletes a job later that it said it couldn't delete", async () => {
    await JobStorage.getJobs();
    db.fail = request => request === 'delete' ? offline() : undefined;
    await expect(JobStorage.deleteJob('1')).rejects.toThrow('offline');
    db.fail = undefined;
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(2);
    expect(db.rows).toHaveLength(2);
});

it('shows a job again, and keeps it, when finishing its delete fails', async () => {
    await JobStorage.getJobs();
    db.before = request => request === 'delete' ? new Promise<void>(() => {}) : undefined;
    void JobStorage.deleteJob('1');
    await settle();
    db.before = undefined;
    db.fail = request => request === 'delete' ? offline() : undefined;
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(2);
    db.fail = undefined;
    await reopen();
    expect(await JobStorage.getJobs()).toHaveLength(2);
    expect(db.rows).toHaveLength(2);
});

it('keeps a job deleted while its delete waits and nothing can be loaded', async () => {
    await JobStorage.getJobs();
    db.before = request => request === 'delete' ? new Promise<void>(() => {}) : undefined;
    void JobStorage.deleteJob('1');
    await settle();
    db.fail = offline;
    await reopen();
    expect((await JobStorage.getJobs()).map(job => job.id)).toEqual(['2']);
});
