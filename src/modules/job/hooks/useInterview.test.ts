import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { analyzeAndFollowUp, generateGeneralBehavioralQuestions, generateTailoredInterviewQuestions } from '../../../services/geminiService';
import { Storage } from '../../../services/storageService';
import type { SavedJob } from '../types';
import { getInterviewResumes, useInterview } from './useInterview';

vi.mock('../../../services/geminiService', () => ({
    analyzeAndFollowUp: vi.fn(),
    generateGeneralBehavioralQuestions: vi.fn(),
    generateTailoredInterviewQuestions: vi.fn(),
}));

describe('getInterviewResumes', () => {
    it('passes only the best resume and recommended visible blocks to tailored interviews', () => {
        const resumes = [{
            id: 'resume-1',
            name: 'Primary',
            blocks: [
                { id: 'summary-1', type: 'summary', title: 'Summary', organization: '', dateRange: '', bullets: ['Summary'], isVisible: true },
                { id: 'work-1', type: 'work', title: 'Planner', organization: 'Transit Co.', dateRange: '2022', bullets: ['ArcGIS'], isVisible: true },
                { id: 'work-2', type: 'work', title: 'Unrelated', organization: 'Other Co.', dateRange: '2020', bullets: ['Baking'], isVisible: true },
                { id: 'hidden-1', type: 'work', title: 'Hidden', organization: 'Other Co.', dateRange: '2019', bullets: ['Hidden'], isVisible: false },
            ],
        }, {
            id: 'resume-2',
            name: 'Secondary',
            blocks: [{ id: 'secondary-1', type: 'work', title: 'Secondary', organization: 'Other Co.', dateRange: '2018', bullets: ['Other'], isVisible: true }],
        }] as any;

        const focused = getInterviewResumes({
            description: 'raw',
            analysis: { bestResumeProfileId: 'resume-1', recommendedBlockIds: ['work-1'] },
        } as any, resumes);

        expect(focused).toHaveLength(1);
        expect(focused[0].id).toBe('resume-1');
        expect(focused[0].blocks.map((block: { id: string }) => block.id)).toEqual(['work-1']);
    });
});

it('lets you answer again when the feedback fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(generateGeneralBehavioralQuestions).mockResolvedValue([{ id: 'q', question: 'Why?' }] as any);
    vi.mocked(analyzeAndFollowUp).mockRejectedValue(new Error('busy'));
    const { result } = renderHook(() => useInterview());
    await act(async () => { await result.current.loadGeneralQuestions(); });
    let ok: boolean | undefined;
    await act(async () => { ok = await result.current.submitResponse('q', 'Because'); });
    expect(ok).toBe(false);
    expect(result.current.responses).toEqual({});
});

it('still prepares a tailored interview when the transcript cannot be loaded', async () => {
    vi.spyOn(Storage, 'getTranscript').mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const questions = [{ id: 'q1', question: 'Why planning?' }] as Awaited<ReturnType<typeof generateTailoredInterviewQuestions>>;
    vi.mocked(generateTailoredInterviewQuestions).mockResolvedValue(questions);
    const { result } = renderHook(() => useInterview());
    await act(() => result.current.loadTailoredQuestions({ id: '1', position: 'Planner', description: 'Plan routes' } as SavedJob, []));
    expect(result.current.questions).toEqual(questions);
    expect(result.current.error).toBeNull();
});
