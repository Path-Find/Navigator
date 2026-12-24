import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobAnalysis, ResumeProfile, SavedJob } from '../../../types';

const generateCoverLetter = vi.hoisted(() => vi.fn());
const me = vi.hoisted(() => ({ fullName: '' }));
vi.mock('../../../services/geminiService', () => ({
    generateCoverLetter,
    generateCoverLetterWithQuality: generateCoverLetter,
    buildJobCandidateContext: vi.fn(),
    deriveCoverLetterSignals: vi.fn(() => []),
    formatParsedJobContext: vi.fn(() => ''),
}));
vi.mock('../../../services/storageService', () => ({ Storage: { getTranscript: vi.fn().mockResolvedValue(null), updateJob: vi.fn(), patchJob: vi.fn(async (job, change) => ({ ...job, ...change(job) })) } }));
vi.mock('../../../services/storage/jobStorage', () => ({ JobStorage: { getJobs: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../../services/ai/jobAiService', () => ({ finalizeCoverLetterOutput: (text: string, name?: string) => name ? `${text}\n${name}` : text, getHardEligibilityRequirements: () => [] }));
vi.mock('../../../services/eventService', () => ({ EventService: { trackUsage: vi.fn() } }));
vi.mock('../../../services/ai/rd/feedbackService', () => ({ RdFeedbackService: {} }));
vi.mock('../../../services/ai/rd/styleService', () => ({ RdStyleService: {} }));
vi.mock('../../../hooks/useNextGen', () => ({ useNextGen: () => false }));
const showError = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ showError }) }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: null, fullName: me.fullName, coverLetterPreferences: '', journey: null }) }));
vi.mock('../../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));

import { useCoverLetterEditor } from './useCoverLetterEditor';
import { Storage } from '../../../services/storageService';

const analysis = { compatibilityScore: 80, distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [], applicationDeadline: null } } as JobAnalysis;
const job = { id: 'job-1', position: 'Planner', company: 'City', description: 'Plan', dateAdded: 1, resumeId: 'primary', status: 'saved', analysis } as SavedJob;
const resume: ResumeProfile = { id: 'primary', name: 'Resume', blocks: [{ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: true }] };
const onJobUpdate = vi.fn();
const targetJobs: never[] = [];

describe('useCoverLetterEditor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        generateCoverLetter.mockResolvedValue({ text: 'Letter', promptVersion: 'v1_direct', styleCategory: 'direct', styleLabel: 'Direct' });
    });

    it('waits for a click before paying for a letter', async () => {
        const { result } = renderHook(() => useCoverLetterEditor({ job, analysis, bestResume: resume, userTier: 'free', targetJobs, onJobUpdate }));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
        expect(generateCoverLetter).not.toHaveBeenCalled();

        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        expect(generateCoverLetter).toHaveBeenCalledOnce();
    });

    it('still writes a letter when the transcript cannot be loaded', async () => {
        vi.mocked(Storage.getTranscript).mockRejectedValueOnce(new Error('offline'));
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        const { result } = renderHook(() => useCoverLetterEditor({ job, analysis, bestResume: resume, userTier: 'free', targetJobs, onJobUpdate }));
        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        expect(generateCoverLetter).toHaveBeenCalledOnce();
        expect(showError).not.toHaveBeenCalled();
    });

    it('saves a letter that could not be reviewed, without a made-up review', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.5);
        const reviewed = { ...job, coverLetter: 'Old', coverLetterCritique: { decision: 'Strong', feedback: [], strengths: [] } } as SavedJob;
        const { result } = renderHook(() => useCoverLetterEditor({ job: reviewed, analysis, bestResume: resume, userTier: 'pro', targetJobs, onJobUpdate }));
        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        expect(onJobUpdate.mock.lastCall![0]).toMatchObject({ coverLetter: 'Letter', coverLetterCritique: undefined });
    });

    it('writes from the posting when the analysis has no job details', async () => {
        const { result } = renderHook(() => useCoverLetterEditor({ job, analysis, bestResume: resume, userTier: 'free', targetJobs, onJobUpdate }));
        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        expect(generateCoverLetter.mock.calls[0][0]).toBe('Plan');
    });

    it.each([
        ['nothing about fit for a job with no score', undefined, undefined],
        ['nothing about fit when the score is stored as empty', null, undefined],
        ['a real score of zero', 0, expect.stringContaining('Low (0/100)')],
    ])('tells the writer %s', async (_name, compatibilityScore, note) => {
        vi.spyOn(Math, 'random').mockReturnValue(0.5);
        const scored = { ...analysis, compatibilityScore } as JobAnalysis;
        for (const userTier of ['free', 'pro'] as const) {
            const { result } = renderHook(() => useCoverLetterEditor({ job, analysis: scored, bestResume: resume, userTier, targetJobs, onJobUpdate }));
            await act(async () => { await result.current.handleGenerateCoverLetter(); });
        }
        const [free, pro] = generateCoverLetter.mock.calls;
        expect([free[3], pro[4]]).toEqual([note, note]);
        // A score of 0 also asks for a letter that admits a poor match.
        expect(pro[11]).toBe(compatibilityScore ?? undefined);
        vi.restoreAllMocks();
    });

    it('asks for a resume instead of writing a letter from an empty one', async () => {
        const { result } = renderHook(() => useCoverLetterEditor({ job, analysis, bestResume: { ...resume, blocks: [] }, userTier: 'free', targetJobs, onJobUpdate }));
        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        expect(generateCoverLetter).not.toHaveBeenCalled();
        expect(showError).toHaveBeenCalledWith('Please upload a resume first.');
    });

    it('shows a tidied letter without saving it over a newer one', async () => {
        me.fullName = 'Sam Lee';
        const written = { ...job, coverLetter: 'Letter' };
        const { result } = renderHook(() => useCoverLetterEditor({ job: written, analysis, bestResume: resume, userTier: 'free', targetJobs, onJobUpdate }));
        expect(result.current.localJob.coverLetter).toBe('Letter\nSam Lee');
        await act(async () => { result.current.handleUpdateContext('Note'); await result.current.saveTyped(); });
        me.fullName = '';
        expect(Storage.updateJob).toHaveBeenCalledOnce();
        expect(Storage.updateJob).toHaveBeenCalledWith(expect.objectContaining({ contextNotes: 'Note', coverLetter: 'Letter' }));
    });
});

describe('saving while typing', () => {
    const written = { ...job, coverLetter: 'Old letter' };
    const props = (current: SavedJob) => ({ job: current, analysis, bestResume: resume, userTier: 'free' as const, targetJobs, onJobUpdate });
    // Like the job page: a saved job comes straight back as the new prop.
    const open = (start: SavedJob = written) => {
        const hook = renderHook((current: SavedJob) => useCoverLetterEditor(props(current)), { initialProps: start });
        onJobUpdate.mockImplementation(updated => hook.rerender(updated));
        return hook;
    };
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const saves = () => vi.mocked(Storage.updateJob).mock.calls.map(([saved]) => saved);

    beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
    afterEach(() => { vi.useRealTimers(); onJobUpdate.mockReset(); });

    it('saves the letter and notes once typing pauses, without touching the letter on screen', async () => {
        const { result } = open();
        for (const text of ['N', 'Ne', 'New']) { act(() => result.current.handleTypeCoverLetter(text)); await wait(300); }
        act(() => result.current.handleUpdateContext('Note'));
        expect(saves()).toEqual([]);
        await wait(1000);
        expect(saves()).toEqual([{ ...written, coverLetter: 'New', contextNotes: 'Note' }]);
        expect(result.current.shownLetter).toBe('Old letter');
        expect(result.current.localJob).toMatchObject({ coverLetter: 'New', contextNotes: 'Note' });
        await act(() => result.current.handleEditCoverLetter('New'));
        expect(result.current.shownLetter).toBe('New');
    });

    it('saves what was just typed when the editor closes', async () => {
        const { result, unmount } = open();
        act(() => result.current.handleTypeCoverLetter('New'));
        onJobUpdate.mockReset();
        unmount();
        expect(onJobUpdate).toHaveBeenCalledOnce();
        expect(saves()).toEqual([{ ...written, coverLetter: 'New' }]);
        await wait(2000);
        expect(saves()).toHaveLength(1);
    });

    it('asks before leaving the page only while typed text is unsaved', async () => {
        const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
        const { result } = open();
        expect(asks()).toBe(false);
        act(() => result.current.handleUpdateContext('Note'));
        expect(asks()).toBe(true);
        await wait(1000);
        expect(asks()).toBe(false);
    });

    it('does not put an old letter back when nothing was typed', async () => {
        const { result, rerender } = open();
        rerender({ ...written, coverLetter: 'Letter from elsewhere' });
        await act(() => result.current.handleEditCoverLetter('Old letter'));
        await wait(2000);
        expect(saves()).toEqual([]);
        expect(result.current.shownLetter).toBe('Letter from elsewhere');
    });

    it('keeps other changes to the job, and typed notes, when either is saved', async () => {
        const { result, rerender } = open();
        act(() => result.current.handleUpdateContext('Note'));
        rerender({ ...written, status: 'applied' });
        expect(result.current.localJob.contextNotes).toBe('Note');
        await wait(1000);
        expect(saves()).toEqual([{ ...written, status: 'applied', contextNotes: 'Note' }]);
    });

    it('saves typed text before writing a new letter, never after it', async () => {
        const { result } = open();
        act(() => result.current.handleTypeCoverLetter('Typed'));
        await act(async () => { await result.current.handleGenerateCoverLetter(); });
        await wait(2000);
        expect(saves()).toHaveLength(1);
        expect(vi.mocked(Storage.updateJob).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(Storage.patchJob).mock.invocationCallOrder[0]);
        expect(result.current.shownLetter).toBe('Letter');
    });
});
