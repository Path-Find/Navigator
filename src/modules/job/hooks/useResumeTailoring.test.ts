import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ExperienceBlock } from '../../resume/types';
import type { JobAnalysis, SavedJob } from '../types';

const tailorExperienceBlock = vi.hoisted(() => vi.fn().mockResolvedValue(['Planned routes']));
vi.mock('../../../services/geminiService', () => ({ tailorExperienceBlock, formatParsedJobContext: () => '' }));
vi.mock('../../../services/storageService', () => ({ Storage: { patchJob: vi.fn() } }));
vi.mock('../../../hooks/useNextGen', () => ({ useNextGen: () => false }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: null }) }));

import { useResumeTailoring } from './useResumeTailoring';

const block = { id: 'b1', type: 'work', title: 'Planner', bullets: ['Routes'] } as ExperienceBlock;

beforeEach(() => { tailorExperienceBlock.mockClear(); });

it.each([
    ['the analysis has no job details', { distilledJob: {} } as JobAnalysis],
    ['there is no analysis', undefined],
])('tailors from the posting when %s', async (_name, analysis) => {
    const job = { id: '1', description: 'Plan bus routes', analysis } as SavedJob;
    const { result } = renderHook(() => useResumeTailoring(job, vi.fn(), vi.fn(), vi.fn()));
    await act(() => result.current.handleHyperTailor(block));
    await act(() => result.current.handleBulkTailor([block]));
    expect(tailorExperienceBlock.mock.calls.map(call => call[1])).toEqual(['Plan bus routes', 'Plan bus routes']);
});
