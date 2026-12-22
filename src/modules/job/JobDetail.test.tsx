import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ job: undefined as unknown }));
vi.mock('./context/JobContext', () => ({ useJobContext: () => ({ activeJob: state.job, isLoading: !state.job }) }));
vi.mock('./hooks/useJobAnalysis', () => ({ useJobAnalysis: () => ({ analysisProgress: null }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ userTier: 'pro' }) }));
vi.mock('../../contexts/GlobalUIContext', () => ({ useGlobalUI: () => ({ setView: vi.fn() }) }));
vi.mock('../../contexts/ModalContext', () => ({ useModal: () => ({ openModal: vi.fn() }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({}) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: [] }) }));
vi.mock('../../services/storageService', () => ({ Storage: { getTargetJobs: () => new Promise(() => {}) } }));
vi.mock('./components/JobProcessingState', () => ({ JobProcessingState: () => null }));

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
