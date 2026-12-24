import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { SavedJob } from '../types';
import { JobPostTab } from './JobPostTab';

const job = (description: string, cleanedDescription?: string) =>
    ({ id: '1', position: 'Planner', company: 'City', description, analysis: cleanedDescription && { cleanedDescription } }) as unknown as SavedJob;

it('shows the end of a posting that was trimmed for scoring, without page labels', () => {
    render(<JobPostTab job={job('Menu\nPlan routes\nApply by Friday', 'Plan routes')} />);
    expect(screen.getByText(/^Plan routes\s+Apply by Friday$/)).toBeInTheDocument();
});

it('shows what was scored when the posting itself is missing', () => {
    render(<JobPostTab job={job('', 'Plan routes')} />);
    expect(screen.getByText('Plan routes')).toBeInTheDocument();
});
