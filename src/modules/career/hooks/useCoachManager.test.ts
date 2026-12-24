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

it("doesn't analyze a goal as if there were no courses or skills when those can't be loaded", async () => {
    storage.getTranscript.mockRejectedValue(new Error('offline'));
    storage.getSkills.mockRejectedValue(new Error('offline'));
    const result = await open();
    const run = () => act(() => result.current.handleRunGapAnalysis('goal', { resumes: [], skills: [] }));
    await run();
    storage.getSkills.mockResolvedValue([]);
    await run();
    expect(analyzeGap).not.toHaveBeenCalled();
    storage.getTranscript.mockResolvedValue(null);
    await run();
    expect(analyzeGap).toHaveBeenCalledWith([], [], [], null);
});
