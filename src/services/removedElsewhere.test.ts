import { beforeEach, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../constants';
import type { CustomSkill, RoleModelProfile, TargetJob } from '../types';

type Row = Record<string, unknown>;
/** The account's tables, and this browser's copy. */
const account = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, hangs: '' }));
const browser = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./storage/storageCore', () => ({
    getUserId: async () => 'me',
    invalidateUserIdCache: () => {},
    Vault: {
        getSecure: async (key: string) => structuredClone(browser.get(key) ?? null),
        setSecure: async (key: string, value: unknown) => { browser.set(key, structuredClone(value)); },
        modifySecure: async (key: string, change: (current: unknown) => unknown) => { browser.set(key, change(structuredClone(browser.get(key) ?? null))); },
    },
}));
vi.mock('../lib/auth-client', () => ({ authClient: {} }));
vi.mock('./storage/jobStorage', () => ({ JobStorage: { sendWaitingJobs: async () => undefined } }));
vi.mock('../lib/data-client', () => ({
    dataClient: {
        from: (table: string) => {
            const rows = () => account.tables[table] ?? [];
            let run = () => ({ data: structuredClone(rows()) as unknown, error: null });
            const add = (added: Row | Row[]) => {
                run = () => { account.tables[table] = [...rows(), ...[added].flat()]; return { data: null, error: null }; };
                return query;
            };
            let wanted: unknown;
            const change = (changes: Row) => {
                run = () => {
                    const row = rows().find(item => item.id === wanted);
                    if (row) Object.assign(row, structuredClone(changes));
                    return { data: row ? [{ id: row.id }] : [], error: null };
                };
                return query;
            };
            const query = {
                select: () => query, eq: (column: string, value: unknown) => { if (column === 'id') wanted = value; return query; }, update: change, order: () => query, limit: () => query, insert: add, upsert: add,
                maybeSingle: () => { run = () => ({ data: null, error: null }); return query; },
                then: (done: (answer: unknown) => unknown, failed: (error: unknown) => unknown) => (account.hangs === table ? new Promise<never>(() => {}) : Promise.resolve()).then(() => run()).then(done, failed),
            };
            return query;
        },
    },
}));
import { Storage } from './storageService';

const goal = (id: string) => ({ id, title: id, description: '', dateAdded: 1 }) as TargetJob;
const model = (id: string) => ({ id, name: id }) as RoleModelProfile;
const ids = (table: string) => account.tables[table].map(row => row.id);
/** What opening the app and the Career pages does. */
const visit = async () => {
    await Storage.syncLocalToCloud();
    const goals = await Storage.getTargetJobs();
    const models = await Storage.getRoleModels();
    return [...goals, ...models].map(item => item.id).sort();
};
const removeElsewhere = (...removed: string[]) => {
    for (const table of ['target_jobs', 'role_models']) account.tables[table] = account.tables[table].filter(row => !removed.includes(row.id as string));
};

beforeEach(() => {
    browser.clear();
    account.hangs = '';
    account.tables = {
        target_jobs: [{ id: 'goal', title: 'goal', date_added: '2026-01-01T00:00:00Z' }],
        role_models: [{ id: 'model', name: 'model', content: { name: 'model' } }],
        user_skills: [],
    };
});

it('does not bring back a goal or role model removed on another device', async () => {
    expect(await visit()).toEqual(['goal', 'model']);
    removeElsewhere('goal', 'model');
    expect(await visit()).toEqual([]);
    expect([...ids('target_jobs'), ...ids('role_models')]).toEqual([]);
});

it('does not bring back ones added here, once removed on another device', async () => {
    await Storage.saveTargetJob(goal('new goal'));
    await Storage.addRoleModel(model('new model'));
    expect(await visit()).toEqual(['goal', 'model', 'new goal', 'new model']);
    removeElsewhere('new goal', 'new model');
    expect(await visit()).toEqual(['goal', 'model']);
});

it.each([
    ['this tab', () => {}],
    ['this tab, when another one has dropped its copy', () => browser.set(STORAGE_KEYS.TARGET_JOBS, [])],
])('does not bring back a goal removed on another device when it is edited in %s', async (_where, meanwhile) => {
    await Storage.saveTargetJob(goal('kept'));
    await visit();
    const shown = (await Storage.getTargetJobs()).find(item => item.id === 'goal')!;
    removeElsewhere('goal');
    meanwhile();
    expect((await Storage.patchTargetJob(shown, () => ({ roadmap: [] }))).map(item => item.id)).not.toContain('goal');
    expect(ids('target_jobs')).toEqual(['kept']);
    expect(await visit()).toEqual(['kept', 'model']);
});

it('saves an edit to a goal the account has, and one to a goal it never got', async () => {
    await visit();
    const [stored] = await Storage.getTargetJobs();
    await Storage.patchTargetJob(stored, () => ({ strictMode: false }));
    browser.set(STORAGE_KEYS.TARGET_JOBS, [goal('only here')]);
    await Storage.patchTargetJob(goal('only here'), () => ({ strictMode: false }));
    expect(account.tables.target_jobs).toMatchObject([{ id: 'goal', strict_mode: false }, { id: 'only here', strict_mode: false }]);
});

it('uploads ones that never reached the account, and does not bring those back later either', async () => {
    browser.set(STORAGE_KEYS.TARGET_JOBS, [goal('goal'), goal('only here')]);
    browser.set(STORAGE_KEYS.ROLE_MODELS, [model('only here too')]);
    // Only opens the app, not the Career pages.
    await Storage.syncLocalToCloud();
    expect(ids('target_jobs')).toEqual(['goal', 'only here']);
    expect(account.tables.role_models[1]).toEqual({ id: 'only here too', user_id: 'me', name: 'only here too', content: model('only here too') });
    removeElsewhere('goal', 'only here', 'only here too');
    expect(await visit()).toEqual(['model']);
});

it('keeps its own bookkeeping out of what the pages and the account get', async () => {
    await visit();
    const [stored] = await Storage.getTargetJobs();
    const lists = [await Storage.getRoleModels(), await Storage.saveTargetJob(stored), await Storage.addRoleModel(model('new'))];
    expect(JSON.stringify([stored, lists, account.tables])).not.toContain('_synced');
});

it('does not upload a skill the account has under another spelling, and uploads two spellings once', async () => {
    const skill = (name: string) => ({ name, proficiency: 'learning', user_id: 'anonymous' }) as CustomSkill;
    account.tables.user_skills = [{ name: 'SQL' }, { name: 'Microsoft Excel' }];
    browser.set(STORAGE_KEYS.SKILLS, [skill('sql'), skill('excel'), skill('Python'), skill('python ')]);
    await Storage.syncLocalToCloud();
    expect(account.tables.user_skills.map(row => row.name)).toEqual(['SQL', 'Microsoft Excel', 'Python']);
    await Storage.syncLocalToCloud();
    expect(account.tables.user_skills).toHaveLength(3);
});

it.each([
    ['opening the app', () => Storage.syncLocalToCloud()],
    ['loading the skills', () => Storage.getSkills()],
])('does not upload its own spelling of a skill once the account\'s is removed elsewhere, after %s', async (_what, see) => {
    account.tables.user_skills = [{ id: '1', user_id: 'me', name: 'SQL', proficiency: 'learning' }];
    browser.set(STORAGE_KEYS.SKILLS, [{ name: 'sql', proficiency: 'expert', user_id: 'anonymous' }, { name: 'Python', proficiency: 'learning', user_id: 'anonymous' }]);
    await see();
    account.tables.user_skills = account.tables.user_skills.filter(row => row.name !== 'SQL');
    await Storage.syncLocalToCloud();
    expect(account.tables.user_skills.map(row => row.name)).toEqual(['Python']);
    expect((await Storage.getSkills()).map(({ name }) => name)).toEqual(['Python']);
});

it('still uploads the rest when one table never answers', async () => {
    vi.useFakeTimers();
    account.hangs = 'user_skills';
    browser.set(STORAGE_KEYS.TARGET_JOBS, [goal('only here')]);
    void Storage.syncLocalToCloud();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ids('target_jobs')).toEqual(['goal', 'only here']);
    vi.useRealTimers();
});
