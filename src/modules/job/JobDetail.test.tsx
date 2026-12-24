import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ job: undefined as unknown, resumes: { resumes: [], isLoading: false, hasLoaded: true }, skills: { skills: [], hasSettled: true }, analysis: vi.fn() }));
vi.mock('./context/JobContext', () => ({ useJobContext: () => ({ activeJob: state.job, isLoading: !state.job }) }));
vi.mock('./hooks/useJobAnalysis', () => ({ useJobAnalysis: (...args: unknown[]) => { state.analysis(...args); return { analysisProgress: null }; } }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ userTier: 'pro' }) }));
vi.mock('../../contexts/GlobalUIContext', () => ({ useGlobalUI: () => ({ setView: vi.fn() }) }));
vi.mock('../../contexts/ModalContext', () => ({ useModal: () => ({ openModal: vi.fn() }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({}) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => state.skills }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => state.resumes }));
vi.mock('../../services/storageService', () => ({ Storage: { getTargetJobs: () => new Promise(() => {}) } }));
vi.mock('./components/JobProcessingState', () => ({ JobProcessingState: ({ analysisProgress }: { analysisProgress: string | null }) => <p>{analysisProgress}</p> }));

import { JobDetail } from './JobDetail';

const failed = (id: string, description: string) => ({ id, position: 'Planner', company: 'City', description, dateAdded: 1, status: 'error' });

it('fills in a failed job that loads late, lets you clear the text, and refreshes for another job', () => {
    const { rerender } = render(<JobDetail />);
    state.job = failed('1', 'First posting');
    rerender(<JobDetail />);
    fireEvent.change(screen.getByDisplayValue('First posting'), { target: { value: '' } });
    expect(screen.queryByDisplayValue('First posting')).not.toBeInTheDocument();

    state.job = failed('2', 'Second posting');
    rerender(<JobDetail />);
    expect(screen.getByDisplayValue('Second posting')).toBeInTheDocument();
});

it("says a new job can't be scored when the resumes failed to load", () => {
    state.job = { ...failed('3', 'Third posting'), status: 'analyzing' };
    state.resumes = { resumes: [], isLoading: true, hasLoaded: false };
    const { rerender } = render(<JobDetail />);
    expect(screen.queryByText(/Failed to load resumes/)).not.toBeInTheDocument();
    state.resumes = { resumes: [], isLoading: false, hasLoaded: false };
    rerender(<JobDetail />);
    expect(screen.getByText('Failed to load resumes. Please refresh.')).toBeInTheDocument();
});

it('waits for both the resumes and the skills before scoring', () => {
    state.job = { ...failed('4', 'Fourth posting'), status: 'analyzing' };
    const ready = (hasLoaded: boolean, hasSettled: boolean) => {
        state.resumes = { resumes: [], isLoading: false, hasLoaded };
        state.skills = { skills: [], hasSettled };
        render(<JobDetail />).unmount();
        return state.analysis.mock.lastCall?.[6];
    };
    expect([ready(true, false), ready(false, true), ready(true, true)]).toEqual([false, false, true]);
});

it('opens a job marked applied that has no analysis, and keeps waiting on one that will be scored', () => {
    state.job = { ...failed('5', 'Fifth posting'), status: 'applied' };
    const { rerender } = render(<JobDetail />);
    expect(screen.getByText('Posting')).toBeInTheDocument();
    expect(screen.getByLabelText('Application status')).toHaveValue('applied');

    state.job = { ...failed('5', 'Fifth posting'), status: 'saved' };
    rerender(<JobDetail />);
    expect(screen.queryByText('Posting')).not.toBeInTheDocument();
});
