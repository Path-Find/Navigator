import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ERROR_MESSAGES } from '../../../utils/errorMessages';

const storage = vi.hoisted(() => ({ getRoleModels: vi.fn(), getTargetJobs: vi.fn(), getTranscript: vi.fn(), getSkills: vi.fn(), patchTargetJob: vi.fn() }));
const analyzeGap = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ showError: vi.fn(), showInfo: vi.fn() }));
vi.mock('../../../services/storageService', () => ({ Storage: storage }));
vi.mock('../../../services/geminiService', () => ({ analyzeGap }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../../lib/auth-client', () => ({ authClient: {} }));
vi.mock('../../../services/usageLimits', () => ({ checkRoleModelLimit: vi.fn() }));
import { useCoachManager } from './useCoachManager';

const goal = { id: 'goal', title: 'Planner', description: '', dateAdded: 1 };
beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    storage.getRoleModels.mockResolvedValue([]);
    storage.getTargetJobs.mockResolvedValue([goal]);
    storage.patchTargetJob.mockResolvedValue([goal]);
});
const open = async () => {
    const { result } = renderHook(() => useCoachManager());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    return result;
};

it("still shows goals when the transcript couldn't be loaded, and says so", async () => {
    storage.getTranscript.mockRejectedValue(new Error('offline'));
    const result = await open();
    expect(result.current.targetJobs).toEqual([goal]);
    expect(toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
});

it.each([['goals', 'getTargetJobs', 'roleModels'], ['role models', 'getRoleModels', 'targetJobs']] as const)("says so when the %s couldn't be loaded, and still shows the rest", async (_what, failing, shown) => {
    storage.getRoleModels.mockResolvedValue([{ id: 'model' }]);
    storage.getTranscript.mockResolvedValue(null);
    storage[failing].mockRejectedValue(new Error('offline'));
    const result = await open();
    expect(result.current[shown]).toHaveLength(1);
    expect(toast.showError.mock.calls).toEqual([[ERROR_MESSAGES.COACH_NOT_LOADED]]);
});

it('says it once when neither could be loaded', async () => {
    storage.getTranscript.mockResolvedValue(null);
    storage.getRoleModels.mockRejectedValue(new Error('offline'));
    storage.getTargetJobs.mockRejectedValue(new Error('offline'));
    await open();
    expect(toast.showError.mock.calls).toEqual([[ERROR_MESSAGES.COACH_NOT_LOADED]]);
});

it("reads skills and courses again before analyzing a goal, and goes ahead without them if that fails", async () => {
    storage.getTranscript.mockRejectedValue(new Error('offline'));
    storage.getSkills.mockRejectedValue(new Error('offline'));
    const result = await open();
    const run = () => act(() => result.current.handleRunGapAnalysis('goal', { resumes: [], skills: [] }));
    await run();
    expect(analyzeGap).toHaveBeenLastCalledWith([], [], [], null);
    storage.getSkills.mockResolvedValue([{ name: 'SQL' }]);
    storage.getTranscript.mockResolvedValue({ semesters: [] });
    await run();
    expect(analyzeGap).toHaveBeenLastCalledWith([], [], [{ name: 'SQL' }], { semesters: [] });
});
