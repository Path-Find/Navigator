import { beforeEach, expect, it, vi } from 'vitest';
import type { SavedJob } from '../../types';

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
let JobStorage: typeof import('./jobStorage').JobStorage;
/** Opens the app again in the same browser. */
const reopen = async () => { vi.resetModules(); ({ JobStorage } = await import('./jobStorage')); };

beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(db, { rows: [row('1'), row('2')], user: 'me', fail: undefined, before: undefined, requests: [] });
    limit = Infinity;
    localStorage.clear();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
        if (value.length > limit) throw new DOMException('exceeded the quota', 'QuotaExceededError');
        setItem.call(this, key, value);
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
    finishLoading();
    await Promise.all([loading, deleting]);
    db.user = undefined;
    await reopen();
    expect((await JobStorage.getJobs()).map(job => job.id)).toEqual(['2']);
});
