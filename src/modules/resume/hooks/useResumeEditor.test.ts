import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CandidateStory, ResumeProfile } from '../types';
import { useResumeEditor } from './useResumeEditor';

it('keeps everything a story holds when an entry is edited or marked as current', async () => {
    const story: CandidateStory = {
        id: 's', text: 'Mapped stops', tags: ['gis'], source: 'profile_interview', approvedAt: 1,
        result: 'Fixed 40', skills: ['GIS'], from: { type: 'entry', id: 'b1' },
    };
    const resume: ResumeProfile = {
        id: 'primary', name: 'Resume', candidateProfile: { signals: [], stories: [story] },
        blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'Metro', dateRange: '2024', bullets: [], isVisible: true }],
    };
    const save = vi.fn<(resumes: ResumeProfile[]) => Promise<boolean>>().mockResolvedValue(true);
    const { result } = renderHook(() => useResumeEditor(resume, [resume], save));
    act(() => { result.current.toggleCurrentBlock('b1'); });
    act(() => { result.current.updateBlock('b1', 'title', 'Lead'); });
    await act(async () => { result.current.saveIfChanged(); });
    expect(save.mock.calls.length).toBeGreaterThan(1);
    for (const [[saved]] of save.mock.calls) expect(saved.candidateProfile?.stories).toEqual([story]);
});
