import { act, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ resumes: [] as unknown[], loading: true, generate: vi.fn() }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getUser: async () => ({ data: { user: { id: 'u' } } }) } }));
vi.mock('../../services/usageLimits', () => ({ checkInterviewLimit: async () => ({ allowed: true }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../contexts/GlobalUIContext', () => ({ useGlobalUI: () => globalUI }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ isAdmin: true, isLoading: false }) }));
vi.mock('./context/JobContext', () => ({ useJobContext: () => ({ jobs: [] }) }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: state.resumes, isLoading: state.loading }) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills, isLoading: state.loading }) }));
vi.mock('../resume/hooks/useSkillDiscovery', () => ({ useSkillDiscovery: () => ({ verifiedSkills: [] }) }));
vi.mock('./utils/interviewUtils', () => ({ computeSnippets: () => [] }));
vi.mock('./hooks/useInterview', () => ({ useInterview: () => ({ questions: [], responses: {}, loadGeneralQuestions: state.generate }) }));
vi.mock('./components/InterviewSessionScreen', () => ({ InterviewSessionScreen: () => null }));
vi.mock('./components/InterviewSelection', () => ({ InterviewSelection: () => null, PracticeModeSelection: () => null }));
vi.mock('./components/CandidateProfileInterview', () => ({ CandidateProfileInterview: () => null }));
const { toast, globalUI, skills } = vi.hoisted(() => ({ toast: { showError: vi.fn() }, globalUI: { setFocusedMode: vi.fn() }, skills: [] }));

import { InterviewAdvisor } from './InterviewAdvisor';

const page = () => <MemoryRouter initialEntries={['/i/general']}><Routes><Route path="/i/:type" element={<InterviewAdvisor />} /></Routes></MemoryRouter>;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });

it('generates questions once, after loading, even when the resume changes mid-interview', async () => {
    const view = render(page());
    await settle();
    expect(state.generate).not.toHaveBeenCalled();

    state.loading = false;
    const loaded = [{ id: 'primary', blocks: [] }];
    state.resumes = loaded;
    view.rerender(page());
    await settle();
    expect(state.generate).toHaveBeenCalledExactlyOnceWith(loaded, skills);

    state.resumes = [{ id: 'primary', blocks: [], candidateProfile: { signals: [], stories: [{}] } }];
    view.rerender(page());
    await settle();
    expect(state.generate).toHaveBeenCalledOnce();
});
