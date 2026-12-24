import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { JobAnalysis, SavedJob } from '../types';

vi.mock('../CoverLetterEditor', () => ({
    CoverLetterEditor: ({ job, analysis, onJobUpdate }: { job: SavedJob; analysis: JobAnalysis; onJobUpdate: (job: SavedJob) => void }) => {
        const [opened] = useState(job.id);
        return <button onClick={() => onJobUpdate(job)}>{opened} {analysis.distilledJob?.roleTitle}</button>;
    },
}));

import { CoverLetterTab } from './CoverLetterTab';

it('starts a fresh editor for each job, so text typed for one never reaches another', () => {
    const tab = (id: string) => <CoverLetterTab job={{ id, analysis: {} as JobAnalysis } as SavedJob} targetJobs={[]} onUpdateJob={vi.fn()} />;
    const { rerender } = render(tab('first'));
    rerender(tab('second'));
    screen.getByText('second', { exact: false });
});

it('opens the editor for a job with no analysis, without adding one to the job', () => {
    const onUpdateJob = vi.fn();
    const job = { id: '1', position: 'Planner', company: 'City', status: 'applied' } as SavedJob;
    render(<CoverLetterTab job={job} targetJobs={[]} onUpdateJob={onUpdateJob} />);
    fireEvent.click(screen.getByText('1 Planner'));
    expect(onUpdateJob).toHaveBeenCalledWith(job);
});
