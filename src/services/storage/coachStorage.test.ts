import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { CoachStorage } from './coachStorage';
import { Vault, getUserId } from './storageCore';
import { dataClient } from '../../lib/data-client';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { RoleModelProfile, TargetJob } from '../../types';

vi.mock('./storageCore', () => ({
    Vault: {
        getSecure: vi.fn(),
        setSecure: vi.fn(),
    },
    getUserId: vi.fn(),
    invalidateUserIdCache: vi.fn(),
}));

vi.mock('../../lib/data-client', () => {
    const chain: any = {
        select: vi.fn(),
        insert: vi.fn(),
        upsert: vi.fn(),
        delete: vi.fn(),
        eq: vi.fn(),
        order: vi.fn(),
    };
    Object.values(chain).forEach(fn => (fn as any).mockReturnValue(chain));
    // Default resolution
    chain.order.mockResolvedValue({ data: [], error: null });
    chain.insert.mockResolvedValue({ error: null });
    chain.upsert.mockResolvedValue({ error: null });
    chain.delete.mockReturnValue(chain);
    chain.eq.mockResolvedValue({ error: null });

    return { dataClient: { from: vi.fn(() => chain) } };
});

vi.mock('../../utils/promiseUtils', () => ({
    withTimeout: vi.fn((p: Promise<any>) => p),
}));

/** Makes the next call a read: `eq` ends a delete in these tests, but comes before `order` in a load. */
const reading = () => {
    const chain = dataClient.from('role_models') as unknown as Record<'eq' | 'order', Mock>;
    chain.eq.mockReturnValueOnce(chain);
    return chain.order;
};

const mockRoleModel = (id: string): RoleModelProfile => ({
    id,
    name: 'Model ' + id,
} as RoleModelProfile);

const mockTargetJob = (id: string): TargetJob => ({
    id,
    title: 'Job ' + id,
    description: 'desc',
    type: 'goal',
    strictMode: true,
    dateAdded: Date.now(),
} as TargetJob);

describe('CoachStorage — Role Models', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getUserId).mockResolvedValue('user');
    });

    it('returns empty array when local store is empty and no cloud user', async () => {
        vi.mocked(getUserId).mockResolvedValue(undefined);
        vi.mocked(Vault.getSecure).mockResolvedValue(null);

        const result = await CoachStorage.getRoleModels();

        expect(result).toEqual([]);
    });

    it('returns locally stored role models when not logged in', async () => {
        vi.mocked(getUserId).mockResolvedValue(undefined);
        const models = [mockRoleModel('rm-1'), mockRoleModel('rm-2')];
        vi.mocked(Vault.getSecure).mockResolvedValue(models);

        const result = await CoachStorage.getRoleModels();

        expect(result).toEqual(models);
    });

    it('returns empty array on decryption failure', async () => {
        vi.mocked(Vault.getSecure).mockResolvedValue(undefined as any);
        reading();

        const result = await CoachStorage.getRoleModels();

        expect(result).toEqual([]);
    });

    it('adds a role model and persists locally', async () => {
        const existing = [mockRoleModel('rm-1')];
        const newModel = mockRoleModel('rm-2');
        vi.mocked(Vault.getSecure).mockResolvedValue(existing);

        const result = await CoachStorage.addRoleModel(newModel);

        expect(result[0]).toEqual(newModel); // prepended
        expect(Vault.setSecure).toHaveBeenCalledWith(
            expect.any(String),
            [{ ...newModel, _synced: true }, existing[0]]
        );
    });

    it('addRoleModel throws when decryption fails', async () => {
        vi.mocked(Vault.getSecure).mockResolvedValue(undefined as any);

        await expect(CoachStorage.addRoleModel(mockRoleModel('rm-x'))).rejects.toThrow('Storage unavailable');
    });

    it('deletes a role model by id', async () => {
        const models = [mockRoleModel('rm-1'), mockRoleModel('rm-2')];
        vi.mocked(Vault.getSecure).mockResolvedValue(models);

        const result = await CoachStorage.deleteRoleModel('rm-1');

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('rm-2');
        expect(Vault.setSecure).toHaveBeenCalledWith(expect.any(String), [models[1]]);
    });
});

describe('CoachStorage — when the server refuses a change', () => {
    const refused = { data: null, error: new Error('refused') };
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getUserId).mockResolvedValue('user');
    });

    it('reports a goal that was not saved instead of keeping it only here', async () => {
        vi.mocked(Vault.getSecure).mockResolvedValue([]);
        (dataClient.from('target_jobs') as any).upsert.mockResolvedValueOnce(refused);
        await expect(CoachStorage.saveTargetJob(mockTargetJob('tj-1'))).rejects.toThrow('refused');
        expect(Vault.setSecure).not.toHaveBeenCalled();
    });

    it('reports a role model that was not saved instead of keeping it only here', async () => {
        vi.mocked(Vault.getSecure).mockResolvedValue([]);
        (dataClient.from('role_models') as any).insert.mockResolvedValueOnce(refused);
        await expect(CoachStorage.addRoleModel(mockRoleModel('rm-1'))).rejects.toThrow('refused');
        expect(Vault.setSecure).not.toHaveBeenCalled();
    });

    it.each(['deleteRoleModel', 'deleteTargetJob'] as const)('%s keeps the item, so it does not vanish and come back', async (remove) => {
        vi.mocked(Vault.getSecure).mockResolvedValue([mockRoleModel('1')]);
        const chain = dataClient.from('role_models') as any;
        chain.delete.mockReturnValueOnce(chain);
        chain.eq.mockResolvedValueOnce(refused);
        await expect(CoachStorage[remove]('1')).rejects.toThrow('refused');
        expect(Vault.setSecure).not.toHaveBeenCalled();
    });
});

describe.each(['getRoleModels', 'getTargetJobs'] as const)('CoachStorage: when %s fails', load => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.mocked(getUserId).mockResolvedValue('user');
        vi.mocked(Vault.getSecure).mockResolvedValue(null);
    });

    it('says so instead of looking like there are none', async () => {
        reading().mockResolvedValueOnce({ data: null, error: new Error('offline') });
        await expect(CoachStorage[load]()).rejects.toThrow(ERROR_MESSAGES.COACH_NOT_LOADED);
        reading().mockRejectedValueOnce(new Error('timed out'));
        await expect(CoachStorage[load]()).rejects.toThrow(ERROR_MESSAGES.COACH_NOT_LOADED);
        vi.mocked(getUserId).mockResolvedValue(undefined);
        await expect(CoachStorage[load](true)).rejects.toThrow(ERROR_MESSAGES.COACH_NOT_LOADED);
    });

    it("shows this browser's copy if there is one", async () => {
        reading().mockResolvedValueOnce({ data: null, error: new Error('offline') });
        vi.mocked(Vault.getSecure).mockResolvedValue([{ id: '1' }]);
        expect(await CoachStorage[load]()).toEqual([{ id: '1' }]);
    });
});

describe('CoachStorage: when the session has ended', () => {
    it.each([
        ['saveTargetJob', () => CoachStorage.saveTargetJob(mockTargetJob('new'))],
        ['patchTargetJob', () => CoachStorage.patchTargetJob(mockTargetJob('1'), () => ({ roadmap: [] }))],
        ['deleteTargetJob', () => CoachStorage.deleteTargetJob('1')],
        ['addRoleModel', () => CoachStorage.addRoleModel(mockRoleModel('new'))],
        ['deleteRoleModel', () => CoachStorage.deleteRoleModel('1')],
    ])('%s says so instead of changing only this browser', async (_name, change) => {
        vi.clearAllMocks();
        vi.mocked(getUserId).mockResolvedValue(undefined);
        vi.mocked(Vault.getSecure).mockResolvedValue([mockTargetJob('1')]);
        await expect(change()).rejects.toThrow(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(Vault.setSecure).not.toHaveBeenCalled();
    });
});

describe('CoachStorage — Target Jobs', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getUserId).mockResolvedValue('user');
    });

    it('returns empty array when no local target jobs', async () => {
        vi.mocked(getUserId).mockResolvedValue(undefined);
        vi.mocked(Vault.getSecure).mockResolvedValue(null);

        const result = await CoachStorage.getTargetJobs();

        expect(result).toEqual([]);
    });

    it('returns locally stored target jobs', async () => {
        vi.mocked(getUserId).mockResolvedValue(undefined);
        const jobs = [mockTargetJob('tj-1')];
        vi.mocked(Vault.getSecure).mockResolvedValue(jobs);

        const result = await CoachStorage.getTargetJobs();

        expect(result).toEqual(jobs);
    });

    it('saves a new target job (prepend)', async () => {
        const existing = [mockTargetJob('tj-1')];
        const newJob = mockTargetJob('tj-2');
        vi.mocked(Vault.getSecure).mockResolvedValue(existing);

        const result = await CoachStorage.saveTargetJob(newJob);

        expect(result[0]).toEqual(newJob);
        expect(result).toHaveLength(2);
    });

    it('updates an existing target job in place', async () => {
        const original = mockTargetJob('tj-1');
        const updated = { ...original, title: 'Updated Title' };
        vi.mocked(Vault.getSecure).mockResolvedValue([original]);

        const result = await CoachStorage.saveTargetJob(updated);

        expect(result).toHaveLength(1);
        expect(result[0].title).toBe('Updated Title');
    });

    it('saveTargetJob throws when decryption fails', async () => {
        vi.mocked(Vault.getSecure).mockResolvedValue(undefined as any);

        await expect(CoachStorage.saveTargetJob(mockTargetJob('tj-x'))).rejects.toThrow('Storage unavailable');
    });

    it('deletes a target job by id', async () => {
        const jobs = [mockTargetJob('tj-1'), mockTargetJob('tj-2')];
        vi.mocked(Vault.getSecure).mockResolvedValue(jobs);

        const result = await CoachStorage.deleteTargetJob('tj-1');

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('tj-2');
    });
});

describe('CoachStorage: overlapping goal saves', () => {
    it('keeps every change when several goals are saved at once', async () => {
        let stored: TargetJob[] = [mockTargetJob('a'), mockTargetJob('b')];
        vi.mocked(getUserId).mockResolvedValue('user');
        vi.mocked(Vault.getSecure).mockImplementation(async () => stored as any);
        vi.mocked(Vault.setSecure).mockImplementation(async (_key, value) => { stored = value as TargetJob[]; });
        await Promise.all(stored.map(goal => CoachStorage.saveTargetJob({ ...goal, strictMode: false })));
        expect(stored.map(goal => goal.strictMode)).toEqual([false, false]);
    });

    it('patchTargetJob keeps edits made while slow work was running', async () => {
        const older = mockTargetJob('a');
        vi.mocked(getUserId).mockResolvedValue('user');
        vi.mocked(Vault.setSecure).mockResolvedValue(undefined);
        vi.mocked(Vault.getSecure).mockResolvedValue([{ ...older, strictMode: false }]);
        const [saved] = await CoachStorage.patchTargetJob(older, () => ({ roadmap: [] }));
        expect(saved).toMatchObject({ strictMode: false, roadmap: [] });
    });
});
