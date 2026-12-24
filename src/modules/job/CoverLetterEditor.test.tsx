import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../resume/types';
import type { JobAnalysis, SavedJob } from './types';

const account = vi.hoisted(() => ({ fullName: null as string | null }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: { id: 'u', email: 'sam@example.com' }, fullName: account.fullName }) }));
vi.mock('../../hooks/useNextGen', () => ({ useNextGen: () => false }));
vi.mock('../../services/ai/rd/feedbackService', () => ({ RdFeedbackService: {} }));
vi.mock('./components/cover-letter/CoverLetterHeader', () => ({ CoverLetterHeader: () => null }));
vi.mock('./hooks/useCoverLetterEditor', () => ({
    useCoverLetterEditor: ({ job }: { job: SavedJob }) => ({ localJob: job, shownLetter: job.coverLetter, hardEligibilityRequirements: [] }),
}));

import { CoverLetterEditor } from './CoverLetterEditor';

const analysis = { distilledJob: { roleTitle: 'Planner', companyName: 'City' } } as JobAnalysis;
const job = { id: '1', position: 'Planner', company: 'City', coverLetter: 'Dear team,\n\nI plan routes.', analysis } as SavedJob;
const open = (letter: SavedJob = job) => render(<CoverLetterEditor job={letter} analysis={analysis} bestResume={{ id: 'primary', name: 'Primary', blocks: [] } as ResumeProfile} userTier="pro" targetJobs={[]} onJobUpdate={vi.fn()} />);
const printed = () => {
    open();
    return document.getElementById('cover-letter-print-target')!;
};

it('prints no made-up name or sign-off when the account has no name', () => {
    const letter = printed();
    expect(letter.textContent).toContain('I plan routes.');
    expect(letter.textContent).not.toMatch(/User|Sincerely/);
});

it('signs the printed letter with the account name', () => {
    account.fullName = 'Sam Lee';
    expect(printed().textContent).toContain('Sincerely,\nSam Lee');
});

it('asks for a resume when there is only an empty one, but still shows a saved letter', () => {
    const { unmount } = open({ ...job, coverLetter: undefined });
    expect(screen.getByText('Resume Required')).toBeInTheDocument();
    unmount();
    open();
    expect(screen.queryByText('Resume Required')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Cover Letter Content')).toHaveTextContent('I plan routes.');
});
