import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useJobAnalysis } from './useJobAnalysis';
import type { JobAnalysis, SavedJob } from '../types';
import type { ResumeProfile } from '../../resume/types';

// --- Mocks ---

vi.mock('../../../services/geminiService', () => ({
    analyzeJobFit: vi.fn(),
}));

vi.mock('../../../services/storageService', () => ({
    Storage: {
        getTranscript: vi.fn().mockResolvedValue(null),
        updateJob: vi.fn(),
    },
}));

vi.mock('../../../utils/localStorage', () => ({
    LocalStorage: {
        get: vi.fn().mockReturnValue(null),
    },
}));

vi.mock('../../../hooks/useNextGen', () => ({
    useNextGen: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../contexts/UserContext', () => ({
    useUser: vi.fn().mockReturnValue({ user: null }),
}));

vi.mock('../../../services/ai/rd/trajectoryService', () => ({
    RdTrajectoryService: {
        getTrajectoryProjection: vi.fn().mockResolvedValue(null),
    },
}));

// --- Helpers ---

import { analyzeJobFit } from '../../../services/geminiService';
import { Storage } from '../../../services/storageService';
import { CURRENT_JOB_ANALYSIS_VERSION } from '../../../constants';

const mockAnalysis = {
    analysisVersion: CURRENT_JOB_ANALYSIS_VERSION,
    compatibilityScore: 85,
    distilledJob: { roleTitle: 'Software Engineer', companyName: 'Acme' },
    strengths: ['TypeScript'],
    weaknesses: [],
};

const makeJob = (status: SavedJob['status'], hasAnalysis = false): SavedJob => ({
    id: 'job-1',
    company: 'Acme',
    position: 'Developer',
    description: 'Build things with TypeScript.',
    status,
    dateAdded: Date.now(),
    resumeId: 'resume-1',
    ...(hasAnalysis ? { analysis: mockAnalysis as any } : {}),
});

const resume: ResumeProfile = {
    id: 'primary', name: 'Primary Experience',
    blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: true }],
};
const noopUpdate = vi.fn();
const noopError = vi.fn();

describe('useJobAnalysis', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('does not auto-trigger when job is saved with a valid analysis', () => {
        const job = makeJob('saved', true);

        renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, noopError, undefined)
        );

        expect(analyzeJobFit).not.toHaveBeenCalled();
    });

    it('does not trigger when job is undefined', () => {
        renderHook(() =>
            useJobAnalysis(undefined, [], [], noopUpdate, noopError, undefined)
        );

        expect(analyzeJobFit).not.toHaveBeenCalled();
    });

    it.each([
        ['a score of 0', { ...mockAnalysis, compatibilityScore: 0 }],
        ['a job waiting for Claude to score it', { ...mockAnalysis, compatibilityScore: undefined, awaitingClaude: true }],
    ])('does not start a paid analysis for %s', async (_name, analysis) => {
        const job = { ...makeJob('saved'), analysis } as unknown as SavedJob;
        const onAnalyze = vi.fn().mockResolvedValue(job);

        renderHook(() => useJobAnalysis(job, [], [], noopUpdate, noopError, onAnalyze));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });

        expect(onAnalyze).not.toHaveBeenCalled();
    });

    it('does not score a job already marked applied by itself', async () => {
        const onAnalyze = vi.fn();
        renderHook(() => useJobAnalysis(makeJob('applied'), [resume], [], noopUpdate, noopError, onAnalyze));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(onAnalyze).not.toHaveBeenCalled();
    });

    it('re-analyzes a saved job with an older analysis version', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        const job = {
            ...makeJob('saved', true),
            analysis: { ...mockAnalysis, analysisVersion: CURRENT_JOB_ANALYSIS_VERSION - 1 } as any,
        };

        renderHook(() =>
            useJobAnalysis(job, [resume], [], noopUpdate, noopError, undefined)
        );

        await waitFor(() => expect(analyzeJobFit).toHaveBeenCalledOnce());
    });

    it('calls onAnalyzeJob instead of analyzeJobFit when provided', async () => {
        const onAnalyzeJob = vi.fn().mockResolvedValue(makeJob('saved', true));
        const job = makeJob('analyzing');

        renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, noopError, onAnalyzeJob)
        );

        await waitFor(() => {
            expect(onAnalyzeJob).toHaveBeenCalledWith(job);
        });
        expect(analyzeJobFit).not.toHaveBeenCalled();
    });

    it('waits for the resumes and skills before scoring, then scores once', async () => {
        const job = makeJob('analyzing');
        const onAnalyze = vi.fn().mockResolvedValue(job);
        const { rerender } = renderHook(({ ready }) => useJobAnalysis(job, [], [], noopUpdate, noopError, onAnalyze, ready), { initialProps: { ready: false } });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(onAnalyze).not.toHaveBeenCalled();

        rerender({ ready: true });
        rerender({ ready: true });
        await waitFor(() => expect(onAnalyze).toHaveBeenCalled());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(onAnalyze).toHaveBeenCalledOnce();
    });

    it.each([
        ['one that needs a resume', { ...mockAnalysis, compatibilityScore: undefined }],
        ['an outdated score', { ...mockAnalysis, analysisVersion: -1 }],
    ])('leaves %s alone until there is a resume, then scores once', async (_name, analysis) => {
        const job = { ...makeJob('saved'), analysis } as unknown as SavedJob;
        const onAnalyze = vi.fn().mockResolvedValue(job);
        const { rerender } = renderHook(({ resumes }) => useJobAnalysis(job, resumes, [], noopUpdate, noopError, onAnalyze), { initialProps: { resumes: [{ ...resume, blocks: [] }] } });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(onAnalyze).not.toHaveBeenCalled();

        rerender({ resumes: [resume] });
        rerender({ resumes: [resume] });
        await waitFor(() => expect(onAnalyze).toHaveBeenCalled());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(onAnalyze).toHaveBeenCalledOnce();
    });

    it('auto-triggers analysis when job status is "analyzing"', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        const job = makeJob('analyzing');

        renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, noopError, undefined)
        );

        await waitFor(() => {
            expect(analyzeJobFit).toHaveBeenCalledOnce();
        });
    });

    it('auto-triggers analysis for a hollow job (saved but no analysis score)', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        // saved but analysis has no compatibilityScore
        const job: SavedJob = {
            ...makeJob('saved'),
            analysis: { compatibilityScore: 0 } as any,
        };

        renderHook(() =>
            useJobAnalysis(job, [resume], [], noopUpdate, noopError, undefined)
        );

        await waitFor(() => {
            expect(analyzeJobFit).toHaveBeenCalledOnce();
        });
    });

    it('calls onUpdateJob with the completed job after analysis', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        const job = makeJob('analyzing');
        const onUpdate = vi.fn();

        renderHook(() =>
            useJobAnalysis(job, [], [], onUpdate, noopError, undefined)
        );

        await waitFor(() => {
            expect(onUpdate).toHaveBeenCalled();
        });

        const updatedJob: SavedJob = onUpdate.mock.calls[0][0];
        expect(updatedJob.analysis).toEqual(mockAnalysis);
        expect(updatedJob.status).toBe('saved');
    });

    it("keeps the job's questions when it is scored again", async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as unknown as JobAnalysis);
        const questions = [{ requirement: 'G licence', question: 'Do you hold one?', answerId: 'a1' }];
        const job = { ...makeJob('analyzing'), analysis: { ...mockAnalysis, questions } } as unknown as SavedJob;
        const onUpdate = vi.fn();

        renderHook(() => useJobAnalysis(job, [], [], onUpdate, noopError, undefined));

        await waitFor(() => expect(onUpdate).toHaveBeenCalled());
        expect(onUpdate.mock.calls[0][0].analysis.questions).toEqual(questions);
    });

    it('still scores when the transcript cannot be loaded', async () => {
        vi.mocked(Storage.getTranscript).mockRejectedValueOnce(new Error('offline'));
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as unknown as JobAnalysis);

        renderHook(() => useJobAnalysis(makeJob('analyzing'), [], [], noopUpdate, noopError, undefined));

        await waitFor(() => expect(analyzeJobFit).toHaveBeenCalledOnce());
        expect(vi.mocked(analyzeJobFit).mock.calls[0][5]).toBeNull();
    });

    it('calls showError when analysis fails with a non-abort error', async () => {
        vi.mocked(analyzeJobFit).mockRejectedValue(new Error('AI unavailable'));
        const job = makeJob('analyzing');
        const onError = vi.fn();

        renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, onError, undefined)
        );

        await waitFor(() => {
            expect(onError).toHaveBeenCalledWith(
                expect.stringContaining('AI unavailable')
            );
        });
    });

    it('does not call showError when analysis is aborted', async () => {
        vi.mocked(analyzeJobFit).mockRejectedValue(new Error('AbortError'));
        const job = makeJob('analyzing');
        const onError = vi.fn();

        renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, onError, undefined)
        );

        await waitFor(() => expect(analyzeJobFit).toHaveBeenCalled());

        expect(onError).not.toHaveBeenCalled();
    });

    it('clears analysisProgress after successful analysis', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        const job = makeJob('analyzing');

        const { result } = renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, noopError, undefined)
        );

        await waitFor(() => {
            expect(result.current.analysisProgress).toBeNull();
        });
    });

    it('does not re-trigger analysis after it has already started', async () => {
        vi.mocked(analyzeJobFit).mockResolvedValue(mockAnalysis as any);
        const job = makeJob('analyzing');

        const { rerender } = renderHook(() =>
            useJobAnalysis(job, [], [], noopUpdate, noopError, undefined)
        );

        await waitFor(() => expect(analyzeJobFit).toHaveBeenCalledOnce());

        rerender();

        // Still only called once
        expect(analyzeJobFit).toHaveBeenCalledOnce();
    });
});
