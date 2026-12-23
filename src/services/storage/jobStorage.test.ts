import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JobStorage } from './jobStorage';
import { Vault, getUserId } from './storageCore';
import { dataClient } from '../../lib/data-client';
import { STORAGE_KEYS } from '../../constants';
import type { SavedJob } from '../../types';

vi.mock('./storageCore', () => ({
    Vault: {
        getSecure: vi.fn(),
        setSecure: vi.fn(),
        modifySecure: vi.fn(),
    },
    getUserId: vi.fn()
}));

vi.mock('../../lib/data-client', () => {
    const mockQueryBuilder: any = {
        insert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        select: vi.fn(),
        eq: vi.fn(),
        order: vi.fn(),
        then: vi.fn()
    };

    // Make mockQueryBuilder methods chainable by default
    mockQueryBuilder.insert.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.update.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.delete.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.select.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.eq.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.order.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.then.mockImplementation((callback: any) =>
        Promise.resolve(callback({ data: [], error: null }))
    );

    return {
        dataClient: {
            from: vi.fn(() => mockQueryBuilder),
        }
    };
});

const VALID_UUID = '123e4567-e89b-12d3-a456-426614174000';

const createMockJob = (id: string, status: SavedJob['status'] = 'saved'): SavedJob => ({
    id,
    position: 'Developer',
    company: 'Tech',
    status,
    dateAdded: Date.now(),
    description: 'A test job description',
    resumeId: 'resume-1'
});

describe('JobStorage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("shows Claude's newer cloud version of a job over this browser's old copy", async () => {
        const local = { ...createMockJob(VALID_UUID), updatedAt: 1_000_000, analysis: { awaitingClaude: true } } as unknown as SavedJob;
        const row = {
            id: VALID_UUID, job_title: 'Developer', company: 'Tech', original_text: 'x', status: 'applied', url: 'https://example.com/1',
            analysis: { compatibilityScore: 72, reaction: { verdict: 'like', at: 1 } }, date_added: new Date(1).toISOString(), updated_at: new Date(2_000_000).toISOString(),
        };
        vi.mocked(getUserId).mockResolvedValue('test-user');
        vi.mocked(Vault.getSecure).mockResolvedValue([local]);
        vi.mocked(Vault.modifySecure).mockImplementation(async (_key, transform) => transform([local]));
        const { dataClient } = await import('../../lib/data-client');
        const builder = dataClient.from('jobs') as unknown as { then: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
        builder.then.mockImplementationOnce((callback: (value: unknown) => unknown) => Promise.resolve(callback({ data: [row], error: null })));

        expect(await JobStorage.getJobs()).toMatchObject([{ status: 'applied', url: 'https://example.com/1', analysis: { compatibilityScore: 72, reaction: { verdict: 'like' } } }]);
        expect(builder.update).not.toHaveBeenCalled();
    });

    it('should add a job to local storage', async () => {
        const mockJob = createMockJob(VALID_UUID);
        vi.mocked(getUserId).mockResolvedValue('test-user');
        vi.mocked(Vault.modifySecure).mockImplementation(async (_key, transform) => transform([]));

        await JobStorage.addJob(mockJob);

        expect(Vault.modifySecure).toHaveBeenCalledWith(STORAGE_KEYS.JOBS_HISTORY, expect.any(Function));
        const transform = vi.mocked(Vault.modifySecure).mock.calls[0][1];
        expect(transform([])).toEqual([{ ...mockJob, updatedAt: expect.any(Number) }]);
    });

    it('should update a job in local storage', async () => {
        const oldJob = createMockJob(VALID_UUID);
        const updatedJob: SavedJob = { ...oldJob, status: 'applied' };
        vi.mocked(getUserId).mockResolvedValue('test-user');
        vi.mocked(Vault.modifySecure).mockImplementation(async (_key, transform) => transform([oldJob]));

        await JobStorage.updateJob(updatedJob);

        expect(Vault.modifySecure).toHaveBeenCalledWith(STORAGE_KEYS.JOBS_HISTORY, expect.any(Function));
        const transform = vi.mocked(Vault.modifySecure).mock.calls[0][1];
        expect(transform([oldJob])).toEqual([expect.objectContaining({ ...updatedJob, updatedAt: expect.any(Number), _unsavedFrom: oldJob })]);
    });

    it('should delete a job from local storage', async () => {
        const mockJob = createMockJob(VALID_UUID);
        vi.mocked(getUserId).mockResolvedValue('test-user');
        vi.mocked(Vault.modifySecure).mockImplementation(async (_key, transform) => transform([mockJob]));

        await JobStorage.deleteJob(VALID_UUID);

        expect(Vault.modifySecure).toHaveBeenCalledWith(STORAGE_KEYS.JOBS_HISTORY, expect.any(Function));
        const transform = vi.mocked(Vault.modifySecure).mock.calls[0][1];
        expect(transform([mockJob])).toEqual([]);
    });
});

it('keeps a job the server refused to delete', async () => {
    vi.clearAllMocks();
    vi.mocked(getUserId).mockResolvedValue('user');
    vi.mocked((dataClient.from('jobs') as any).then).mockImplementationOnce((done: any) => Promise.resolve(done({ error: new Error('refused') })));
    await expect(JobStorage.deleteJob(VALID_UUID)).rejects.toThrow('refused');
    expect(Vault.modifySecure).not.toHaveBeenCalled();
});

it('patchJob keeps edits made while slow work was running', async () => {
    const older = { id: '1', position: 'Planner', status: 'saved' } as SavedJob;
    vi.mocked(getUserId).mockResolvedValue(null);
    vi.mocked(Vault.getSecure).mockResolvedValue([{ ...older, status: 'applied' }]);
    const saved = await JobStorage.patchJob(older, () => ({ coverLetter: 'Letter' }));
    expect(saved).toMatchObject({ status: 'applied', coverLetter: 'Letter' });
});
