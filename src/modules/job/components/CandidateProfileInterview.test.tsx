import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../resume/types';

const state = vi.hoisted(() => ({ resumes: [] as unknown[], save: vi.fn() }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../../../lib/auth-client', () => ({ authClient: { getUser: async () => ({ data: { user: { id: 'u' } } }) } }));
vi.mock('../../../services/usageLimits', () => ({ checkInterviewLimit: async () => ({ allowed: true }) }));
vi.mock('../../../services/ai/interviewAiService', () => ({ summarizeCandidateProfile: vi.fn() }));
vi.mock('../../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: state.resumes, handleUpdateResume: state.save }) }));
vi.mock('../../../components/common/InterviewChat', () => ({ InterviewChat: () => <p>interview</p> }));

import { CandidateProfileInterview } from './CandidateProfileInterview';

it('asks a profile question again when saving the choice failed', async () => {
    state.resumes = [{ id: 'primary', name: 'Primary', blocks: [
        { id: 'w', type: 'work', title: 'Planner', organization: 'Example Co', dateRange: '2020', bullets: [], isVisible: true },
        { id: 'e', type: 'education', title: 'Diploma', organization: 'Example College', dateRange: '2024 - Present', bullets: [], isVisible: true },
    ] }] satisfies ResumeProfile[];
    // Like the real provider, a failed edit stays on screen.
    const answer = (isSaved: boolean) => async (resume: ResumeProfile) => { state.resumes = [resume]; return isSaved; };
    state.save.mockImplementationOnce(answer(false)).mockImplementation(answer(true));
    render(<CandidateProfileInterview />);
    const confirm = () => act(async () => { fireEvent.click(screen.getByText('That’s right')); });
    await confirm();
    expect(screen.getByText('Is this education still current?')).toBeInTheDocument();
    await confirm();
    expect(screen.getByText('interview')).toBeInTheDocument();
    expect(state.save.mock.calls[1][0].candidateProfile.insights).toHaveLength(1);
});
