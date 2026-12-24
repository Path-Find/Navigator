import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../resume/types';
import type { InterviewQuestion, InterviewResponseAnalysis } from '../types';

vi.mock('../../../services/geminiService', () => ({ reviewInterviewerQuestions: vi.fn() }));
vi.mock('../hooks/useInterview', () => ({ getInterviewJobContext: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ showError: vi.fn() }) }));

import { InterviewSessionScreen } from './InterviewSessionScreen';

const questions: InterviewQuestion[] = [{ id: 'q1', question: 'Describe a project.', category: 'behavioral' }];
const analysis: InterviewResponseAnalysis = {
    decision: 'Strong', feedback: 'Clear.', strengths: [], improvements: [], betterVersion: '',
    resumeSuggestions: [{ type: 'add', suggestion: 'Mention the tracker', impact: 'Shows initiative' }],
};

it('does not call a resume suggestion saved when its save failed, and sends it once on a retry', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const save = vi.fn<(resume: ResumeProfile) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
    // Like the real provider, a failed edit stays on screen.
    const Page = () => {
        const [resumes, setResumes] = React.useState<ResumeProfile[]>([{ id: 'primary', name: 'Primary', blocks: [] }]);
        const [isAnswered, setIsAnswered] = React.useState(false);
        return <><button onClick={() => setIsAnswered(true)}>answer</button><InterviewSessionScreen
            questions={questions} currentQuestionIndex={0} responses={isAnswered ? { q1: { response: 'I built a tracker.', analysis } } : {}}
            mode="session" sessionType="general" jobs={[]} selectedJobId={null} onJobSelected={vi.fn()}
            resumes={resumes} verifiedSkills={[]} resumeSnippets={[]} isSessionLoading={false} isLoading={false}
            userResponse="" setUserResponse={vi.fn()} handleSubmit={vi.fn()} nextQuestion={vi.fn()} isLastQuestion={false}
            handleUpdateResume={resume => { setResumes([resume]); return save(resume); }} onSaveStory={vi.fn()}
        /></>;
    };
    render(<Page />);
    fireEvent.click(screen.getByText('Continue interview'));
    fireEvent.click(screen.getByText('answer'));
    const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save suggestion' })); });
    await press();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    await press();
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(save.mock.calls[1][0].suggestedUpdates).toHaveLength(1);
    vi.unstubAllGlobals();
});
