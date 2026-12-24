import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserTier } from '../../types/app';
import type { ResumeProfile } from '../resume/types';
import type { JobAnalysis, SavedJob } from './types';

const mocks = vi.hoisted(() => ({ generate: vi.fn(), update: vi.fn(), showError: vi.fn() }));
vi.mock('../../services/geminiService', () => ({
    generateCoverLetter: mocks.generate, generateCoverLetterWithQuality: mocks.generate,
    buildJobCandidateContext: vi.fn(), deriveCoverLetterSignals: () => [], formatParsedJobContext: () => '',
}));
vi.mock('../../services/storageService', () => ({ Storage: { getTranscript: async () => null, updateJob: mocks.update } }));
vi.mock('../../services/storage/jobStorage', () => ({ JobStorage: { getJobs: async () => [] } }));
vi.mock('../../services/eventService', () => ({ EventService: {} }));
vi.mock('../../services/ai/rd/feedbackService', () => ({ RdFeedbackService: {} }));
vi.mock('../../services/ai/rd/styleService', () => ({ RdStyleService: {} }));
vi.mock('../../hooks/useNextGen', () => ({ useNextGen: () => false }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: null, fullName: null }) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));

import { CoverLetterEditor } from './CoverLetterEditor';
import { CoverLetterTab } from './components/CoverLetterTab';
import { ProhibitionAlert } from './components/ProhibitionAlert';

const resume = { id: 'primary', name: 'Resume', blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: true }] } as ResumeProfile;
const analysis = (isAiBanned: boolean) => ({ distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [], isAiBanned } }) as unknown as JobAnalysis;
const Page = ({ start, tier }: { start: SavedJob; tier: UserTier }) => {
    const [job, setJob] = useState(start);
    return <CoverLetterEditor job={job} analysis={job.analysis!} bestResume={resume} userTier={tier} targetJobs={[]} onJobUpdate={setJob} />;
};
const open = (isAiBanned: boolean, coverLetter?: string, tier: UserTier = 'free') =>
    render(<Page tier={tier} start={{ id: '1', position: 'Planner', company: 'City', description: 'Plan', coverLetter, analysis: analysis(isAiBanned) } as SavedJob} />);
const editor = () => screen.getByLabelText('Cover Letter Content');
const write = async (text: string) => {
    editor().textContent = text;
    // jsdom has no innerText.
    Object.defineProperty(editor(), 'innerText', { value: text, configurable: true });
    fireEvent.input(editor());
    // Drawing the page again must not take away what was just typed.
    expect(editor().textContent).toBe(text);
    await act(async () => { fireEvent.blur(editor()); });
};

beforeEach(() => { vi.clearAllMocks(); });

it('gives an empty editor to write in on a job that bans AI, and saves what is written', async () => {
    open(true);
    fireEvent.click(screen.getByText("I'll write it myself"));
    expect(editor()).toHaveTextContent('');
    const box = editor();
    await write('Dear team');
    expect(editor()).toBe(box);
    expect(editor()).toHaveTextContent('Dear team');
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ coverLetter: 'Dear team' }));

    await write('');
    expect(mocks.update).toHaveBeenLastCalledWith(expect.objectContaining({ coverLetter: '' }));
    expect(editor()).toBeInTheDocument();
    expect(mocks.generate).not.toHaveBeenCalled();
});

it('goes back to the choice, not an empty editor, when a reference draft fails', async () => {
    mocks.generate.mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    open(true);
    await act(async () => { fireEvent.click(screen.getByText('Generate for reference only')); });
    expect(mocks.showError).toHaveBeenCalled();
    expect(screen.getByText("I'll write it myself")).toBeInTheDocument();
});

it('still offers a draft after clearing a letter for a job with no ban', async () => {
    open(false, 'Dear team');
    await write('');
    expect(screen.getByText('Ready to Draft')).toBeInTheDocument();
});

const BANNED = 'Plan bus routes.\nDo not use AI to write your application.';
const placeholder = { analysisVersion: 1, awaitingClaude: true, reasoning: 'Not scored yet.', strengths: [], weaknesses: [], distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [], applicationDeadline: null } } as JobAnalysis;
const openUnscored = (unscored: Partial<SavedJob>) => {
    const job = { id: '1', position: 'Planner', company: 'City', description: BANNED, status: 'applied', dateAdded: 1, resumeId: 'primary', ...unscored } as SavedJob;
    render(<><ProhibitionAlert job={job} /><CoverLetterTab job={job} bestResume={resume} userTier="free" targetJobs={[]} onUpdateJob={mocks.update} /></>);
};

it.each([
    ['no analysis', undefined],
    ['one Claude saved but has not scored', placeholder],
])('warns before generating for a job with %s, when its posting bans AI', async (_name, analysis) => {
    openUnscored({ analysis });
    expect(screen.getByText('AI Usage Highly Restricted')).toBeInTheDocument();
    expect(screen.getByText('Employer AI Prohibition Detected')).toBeInTheDocument();
    expect(screen.queryByText('Generate Story')).not.toBeInTheDocument();
    expect(screen.getByText('Generate for reference only')).toBeInTheDocument();

    fireEvent.click(screen.getByText("I'll write it myself"));
    await write('Dear team');
    // The ban is worked out for the screen. Saving it would make the job look analyzed.
    expect(mocks.update).toHaveBeenLastCalledWith(expect.objectContaining({ coverLetter: 'Dear team', analysis }));
});

it('gives no warning for a job with no analysis and no ban in its posting', () => {
    openUnscored({ description: 'Plan bus routes.' });
    expect(screen.queryByText('AI Usage Highly Restricted')).not.toBeInTheDocument();
    expect(screen.getByText('Generate Story')).toBeInTheDocument();
});

it('finds a ban in the posting that an older analysis missed', () => {
    openUnscored({ analysis: analysis(false) });
    expect(screen.getByText('AI Usage Highly Restricted')).toBeInTheDocument();
    expect(screen.getByText('Generate for reference only')).toBeInTheDocument();
});

describe('the Generate button at the top, on a job that bans AI', () => {
    it('is not there while the choice is on screen, and brings the choice back after it', () => {
        open(true);
        expect(screen.queryByText('Generate')).not.toBeInTheDocument();
        fireEvent.click(screen.getByText("I'll write it myself"));
        fireEvent.click(screen.getByText('Generate'));
        expect(screen.getByText('Generate for reference only')).toBeInTheDocument();
        expect(mocks.generate).not.toHaveBeenCalled();
    });

    it('is still a direct way to generate when there is no ban', async () => {
        mocks.generate.mockRejectedValue(new Error('offline'));
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        open(false);
        await act(async () => { fireEvent.click(screen.getByText('Generate')); });
        expect(mocks.generate).toHaveBeenCalledOnce();
    });
});

it('gives the choice, not a "Generate Draft" button, when the letter is cleared with the notes open', async () => {
    open(true, 'Dear team', 'plus');
    fireEvent.click(screen.getByText('Refine'));
    expect(screen.getByText('Refine Draft with Context')).toBeInTheDocument();
    await write('');
    expect(screen.queryByText('Generate Draft')).not.toBeInTheDocument();
    expect(screen.getByText('Generate for reference only')).toBeInTheDocument();
});
