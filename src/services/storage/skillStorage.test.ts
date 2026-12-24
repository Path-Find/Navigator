import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomSkill } from '../../types';

type Row = Record<string, unknown> & { name: string };
const world = vi.hoisted(() => ({
    session: 'user-1' as string | undefined,
    cache: null as unknown,
    rows: [] as unknown[],
    /** The account can't be read. */
    unreadable: false,
    /** Runs once, just before the next write. */
    beforeWrite: null as (() => void) | null,
}));
vi.mock('./storageCore', () => ({
    Vault: {
        getSecure: async () => world.cache,
        setSecure: async (_key: string, value: unknown) => { world.cache = value; },
    },
    getUserId: async () => world.session,
    invalidateUserIdCache: vi.fn(),
}));
vi.mock('../../lib/data-client', () => {
    const rows = () => world.rows as Row[];
    const from = () => {
        const wanted: [string, unknown][] = [];
        let act = (): { data: unknown; error: unknown } => world.unreadable
            ? { data: null, error: { message: 'offline' } }
            : { data: rows().map(row => ({ ...row })), error: null };
        const matches = (row: Row) => wanted.every(([column, value]) => row[column] === value);
        const write = (change: () => { data: unknown; error: unknown }) => {
            act = () => { world.beforeWrite?.(); world.beforeWrite = null; return change(); };
            return query;
        };
        const add = (row: Row) => {
            const added = { id: `id-${row.name}`, evidence: null, ...row };
            world.rows = [...rows(), added];
            return { data: added, error: null };
        };
        const query = {
            select: () => query, order: () => query, single: () => query,
            eq: (column: string, value: unknown) => { wanted.push([column, value]); return query; },
            insert: (row: Row) => write(() => rows().some(({ name }) => name === row.name)
                ? { data: null, error: { code: '23505', message: 'duplicate key' } } : add(row)),
            upsert: (row: Row) => write(() => {
                const existing = rows().find(({ name }) => name === row.name);
                return existing ? { data: Object.assign(existing, JSON.parse(JSON.stringify(row))), error: null } : add(row);
            }),
            update: (changes: Partial<Row>) => write(() => {
                const existing = rows().find(matches);
                return existing ? { data: { ...Object.assign(existing, JSON.parse(JSON.stringify(changes))) }, error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
            }),
            delete: () => write(() => { world.rows = rows().filter(row => !matches(row)); return { data: null, error: null }; }),
            then: (done: (answer: unknown) => unknown, failed: (error: unknown) => unknown) => Promise.resolve().then(() => act()).then(done, failed),
        };
        return query;
    };
    return { dataClient: { from } };
});

import { SkillStorage } from './skillStorage';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

const makeSkill = (name: string, changes: Partial<CustomSkill> = {}): CustomSkill => ({
    id: `id-${name}`, name, proficiency: 'expert', evidence: 'Used at work', user_id: 'user-1',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...changes,
});
const stored = () => world.rows as CustomSkill[];
const storedNames = () => stored().map(({ name }) => name);

beforeEach(() => {
    world.session = 'user-1';
    world.cache = null;
    world.rows = [];
    world.unreadable = false;
    world.beforeWrite = null;
});

describe('getSkills', () => {
    it('shows only what this browser has when signed out', async () => {
        world.session = undefined;
        expect(await SkillStorage.getSkills()).toEqual([]);
        world.cache = [makeSkill('SQL')];
        expect(await SkillStorage.getSkills()).toEqual([makeSkill('SQL')]);
    });

    it('returns nothing when this browser\'s copy cannot be read', async () => {
        world.session = undefined;
        world.cache = undefined;
        expect(await SkillStorage.getSkills()).toEqual([]);
    });

    it('drops a cached skill removed from the account, and keeps ones never uploaded', async () => {
        const offline = makeSkill('SQL', { user_id: 'anonymous' });
        world.cache = [makeSkill('Python'), offline];
        expect(await SkillStorage.getSkills()).toEqual([offline]);
        expect(world.cache).toEqual([offline]);
    });
});

describe('when the session has ended', () => {
    beforeEach(() => {
        world.session = undefined;
        world.rows = [makeSkill('SQL')];
        world.cache = [makeSkill('SQL')];
    });

    it('refuses to save, instead of keeping the change only in this browser', async () => {
        await expect(SkillStorage.saveSkill({ name: 'Python', proficiency: 'learning' })).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(world.cache).toEqual([makeSkill('SQL')]);
    });

    it('refuses to remove a skill, which would come back', async () => {
        await expect(SkillStorage.deleteSkill('SQL')).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(world.cache).toEqual([makeSkill('SQL')]);
    });
});

describe('saveSkill', () => {
    it('stores known aliases under their canonical name', async () => {
        const saved = await SkillStorage.saveSkill({ name: 'Communications Skills', proficiency: 'learning' });
        expect(saved.name).toBe('Communication');
        expect(storedNames()).toEqual(['Communication']);
        expect(world.cache).toEqual([saved]);
    });
});

describe('deleteSkill', () => {
    it('removes the skill from the account and this browser', async () => {
        world.rows = [makeSkill('Python'), makeSkill('SQL')];
        world.cache = [makeSkill('Python'), makeSkill('SQL')];
        await SkillStorage.deleteSkill('Python');
        expect(storedNames()).toEqual(['SQL']);
        expect(world.cache).toEqual([makeSkill('SQL')]);
    });

    it('does nothing for a skill that is not there', async () => {
        world.rows = [makeSkill('SQL')];
        await SkillStorage.deleteSkill('Python');
        expect(storedNames()).toEqual(['SQL']);
    });
});
