import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../resume/types';
import type { JobAnalysis, SavedJob } from '../types';

const generateTailoredSummary = vi.hoisted(() => vi.fn().mockResolvedValue('Summary'));
vi.mock('../../../services/geminiService', () => ({ generateTailoredSummary, formatParsedJobContext: () => '' }));
vi.mock('../../../services/storageService', () => ({ Storage: { patchJob: vi.fn() } }));

import { useSummaryGeneration } from './useSummaryGeneration';

const job = { id: '1', analysis: { distilledJob: {} } as JobAnalysis } as SavedJob;
const resume: ResumeProfile = { id: 'primary', name: 'Resume', blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: true }] };

it('asks for a resume instead of writing a summary from an empty one', async () => {
    const showError = vi.fn();
    const { result, rerender } = renderHook(({ resumes }) => useSummaryGeneration(job, resumes, vi.fn(), showError), { initialProps: { resumes: [{ ...resume, blocks: [] }] } });
    await act(() => result.current.handleGenerateSummary());
    expect(generateTailoredSummary).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledWith('Please upload a resume first.');

    rerender({ resumes: [resume] });
    await act(() => result.current.handleGenerateSummary());
    expect(generateTailoredSummary).toHaveBeenCalledOnce();
});
