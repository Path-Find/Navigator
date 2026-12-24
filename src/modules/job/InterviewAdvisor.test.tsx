import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ resumes: [] as unknown[], loading: true, generate: vi.fn(), questions: [] as unknown[], responses: {}, save: vi.fn(), markStorySaved: vi.fn() }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getUser: async () => ({ data: { user: { id: 'u' } } }) } }));
vi.mock('../../services/usageLimits', () => ({ checkInterviewLimit: async () => ({ allowed: true }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../contexts/GlobalUIContext', () => ({ useGlobalUI: () => globalUI }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ isAdmin: true, isLoading: false }) }));
vi.mock('./context/JobContext', () => ({ useJobContext: () => ({ jobs: [] }) }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: state.resumes, isLoading: state.loading, handleUpdateResume: state.save }) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills, isLoading: state.loading }) }));
vi.mock('../resume/hooks/useSkillDiscovery', () => ({ useSkillDiscovery: () => ({ verifiedSkills: [] }) }));
vi.mock('./utils/interviewUtils', () => ({ computeSnippets: () => [] }));
vi.mock('./hooks/useInterview', () => ({ useInterview: () => ({ questions: state.questions, responses: state.responses, loadGeneralQuestions: state.generate, markStorySaved: state.markStorySaved }) }));
vi.mock('./components/InterviewSessionScreen', () => ({ InterviewSessionScreen: ({ onSaveStory }: { onSaveStory: (id: string) => void }) => <button onClick={() => onSaveStory('q1')}>save story</button> }));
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

it('marks a story saved only once it is stored, even though a failed one stays in the list', async () => {
    const saved = () => act(async () => { screen.getByText('save story').click(); });
    state.loading = false;
    state.questions = [{ id: 'q1', question: 'Describe a project.', category: 'behavioral' }];
    state.responses = { q1: { response: 'I built a tracker.' } };
    state.resumes = [{ id: 'primary', blocks: [] }];
    state.save.mockResolvedValueOnce(false).mockResolvedValue(true);
    const view = render(page());
    await settle();
    await saved();
    expect(state.markStorySaved).not.toHaveBeenCalled();

    state.resumes = [state.save.mock.calls[0][0]];
    view.rerender(page());
    await saved();
    expect(state.save).toHaveBeenCalledTimes(2);
    expect(state.save.mock.calls[1][0].candidateProfile.stories).toHaveLength(1);
    expect(state.markStorySaved).toHaveBeenCalledExactlyOnceWith('q1');
});
