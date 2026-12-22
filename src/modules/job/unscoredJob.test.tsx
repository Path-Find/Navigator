import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JobAnalysis, SavedJob } from './types';

vi.mock('./context/JobContext', () => ({ useJobContext: () => ({ handleUpdateJob: vi.fn(), handleAnalyzeJob: analyze }) }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: [] }) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: null }) }));
vi.mock('../../hooks/useNextGen', () => ({ useNextGen: () => false }));
const analyze = vi.hoisted(() => vi.fn());

import { AnalysisTab } from './components/AnalysisTab';
import { MatchSidebar } from './components/MatchSidebar';

// What the MCP server's save_job stores before Claude scores the job.
const analysis: JobAnalysis = {
    analysisVersion: 1, awaitingClaude: true, reasoning: 'Not scored yet.', strengths: [], weaknesses: [],
    distilledJob: { roleTitle: 'Planner', companyName: 'City', location: null, applicationDeadline: null, keySkills: [], coreResponsibilities: [] },
};
const job = { id: '1', position: 'Planner', company: 'City', description: 'Plan', dateAdded: 1, status: 'saved', analysis } as unknown as SavedJob;

it('shows the exact score to Pro only', () => {
    const scored = { ...job, analysis: { ...analysis, compatibilityScore: 72 } };
    const { container, rerender } = render(<MatchSidebar job={scored} analysisProgress={null} userTier="plus" openModal={vi.fn()} />);
    expect(screen.getByText('Good')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('72');
    rerender(<MatchSidebar job={scored} analysisProgress={null} userTier="pro" openModal={vi.fn()} />);
    expect(screen.getByText('72')).toBeInTheDocument();
});

describe('a job Claude saved but has not scored', () => {
    it('reads as not analyzed, with no made-up score and no paid call', async () => {
        const { container } = render(<>
            <AnalysisTab job={job} analysisProgress={null} userTier="free" openModal={vi.fn()} />
            <MatchSidebar job={job} analysisProgress={null} userTier="free" openModal={vi.fn()} />
        </>);
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(screen.getByText('Not Analyzed')).toBeInTheDocument();
        expect(container.textContent).not.toMatch(/undefined|NaN/);
        expect(analyze).not.toHaveBeenCalled();
    });
});

it('the Analysis tab does not start a second analysis of an outdated score', async () => {
    const outdated = { ...job, analysis: { ...analysis, awaitingClaude: undefined, compatibilityScore: 72, analysisVersion: -1 } };
    render(<AnalysisTab job={outdated} analysisProgress={null} userTier="pro" openModal={vi.fn()} />);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(analyze).not.toHaveBeenCalled();
});
