import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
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

const resume = { id: 'primary', name: 'Resume', blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: true }] } as ResumeProfile;
const analysis = (isAiBanned: boolean) => ({ distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [], isAiBanned } }) as unknown as JobAnalysis;
const Page = ({ start }: { start: SavedJob }) => {
    const [job, setJob] = useState(start);
    return <CoverLetterEditor job={job} analysis={job.analysis!} bestResume={resume} userTier="free" targetJobs={[]} onJobUpdate={setJob} />;
};
const open = (isAiBanned: boolean, coverLetter?: string) =>
    render(<Page start={{ id: '1', position: 'Planner', company: 'City', description: 'Plan', coverLetter, analysis: analysis(isAiBanned) } as SavedJob} />);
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
