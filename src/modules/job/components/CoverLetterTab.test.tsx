import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { JobAnalysis, SavedJob } from '../types';

vi.mock('../CoverLetterEditor', () => ({
    CoverLetterEditor: ({ job }: { job: SavedJob }) => { const [opened] = useState(job.id); return <p>{opened}</p>; },
}));

import { CoverLetterTab } from './CoverLetterTab';

it('starts a fresh editor for each job, so text typed for one never reaches another', () => {
    const tab = (id: string) => <CoverLetterTab job={{ id, analysis: {} as JobAnalysis } as SavedJob} targetJobs={[]} onUpdateJob={vi.fn()} />;
    const { rerender } = render(tab('first'));
    rerender(tab('second'));
    screen.getByText('second');
});
