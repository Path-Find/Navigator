import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { JobAnalysis, SavedJob } from '../types';

const s = vi.hoisted(() => ({ user: { id: 'u' }, toast: { showError: vi.fn(), showInfo: vi.fn() }, load: vi.fn(), remove: vi.fn(), update: vi.fn(), navigate: vi.fn(), analyze: vi.fn(), transcript: vi.fn() }));
vi.mock('react-router', () => ({ useNavigate: () => s.navigate }));
vi.mock('../../../services/geminiService', () => ({ analyzeJobFit: s.analyze }));
vi.mock('../../../services/scraperService', () => ({ ScraperService: {} }));
vi.mock('../../../services/storageService', () => ({ Storage: { getTranscript: s.transcript, updateJob: s.update, deleteJob: s.remove } }));
vi.mock('../../../services/ai/rd/feedbackService', () => ({ RdFeedbackService: {} }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => s.toast }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: s.user, isAdmin: true }) }));
vi.mock('../../../hooks/useNextGen', () => ({ useNextGen: () => false }));
vi.mock('../../../services/notionApplicationsService', () => ({ loadNotionApplications: async () => null }));
vi.mock('./useApplicationNudge', () => ({ useApplicationNudge: () => ({}) }));
vi.mock('./useUsageLimits', () => ({ useUsageLimits: () => ({ setUsageStats: vi.fn() }) }));
vi.mock('./useJobManagerHelpers', () => ({ loadInitialJobsAndUsage: s.load }));
import { useJobManager } from './useJobManager';
import { ERROR_MESSAGES } from '../../../utils/errorMessages';
import { fromCloudAnalysis, toCloudAnalysis } from '../../../services/storage/tailoredText';

const scored = { id: '1', position: 'Planner', company: 'City', description: 'Plan', dateAdded: 1, status: 'saved', analysis: { compatibilityScore: 80 } } as unknown as SavedJob;
const open = async (job: SavedJob) => {
    s.load.mockResolvedValue({ jobs: [job] });
    const { result } = renderHook(() => useJobManager());
    await waitFor(() => expect(result.current.jobs).toHaveLength(1));
    return result;
};
const analyze = (result: { current: ReturnType<typeof useJobManager> }, job: SavedJob) =>
    act(async () => { await expect(result.current.handleAnalyzeJob(job, { resumes: [], skills: [] })).rejects.toThrow('busy'); });

beforeEach(() => { vi.clearAllMocks(); s.analyze.mockRejectedValue(new Error('busy')); s.update.mockResolvedValue([]); s.transcript.mockResolvedValue(null); });

it('keeps the earlier score when scoring again fails', async () => {
    const result = await open(scored);
    await analyze(result, scored);
    expect(result.current.jobs[0]).toMatchObject({ status: 'saved', analysis: { compatibilityScore: 80 } });
    expect(s.update).not.toHaveBeenCalled();
});

it('shows a first analysis that fails as an error', async () => {
    const fresh = { ...scored, status: 'analyzing', analysis: undefined } as SavedJob;
    const result = await open(fresh);
    await analyze(result, fresh);
    expect(result.current.jobs[0]).toMatchObject({ status: 'error', progressMessage: 'busy' });
});

it('puts a job back and says so when it cannot be deleted', async () => {
    s.remove.mockRejectedValue(new Error('refused'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await open(scored);
    await act(async () => { result.current.handleDeleteJob('1'); });
    expect(result.current.jobs).toHaveLength(1);
    expect(s.toast.showError).toHaveBeenCalledOnce();
});

it('says why a job was not deleted when the session ended', async () => {
    s.remove.mockRejectedValue(new Error(ERROR_MESSAGES.SESSION_UNCONFIRMED));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await open(scored);
    await act(async () => { result.current.handleDeleteJob('1'); });
    expect(result.current.jobs).toHaveLength(1);
    expect(s.toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.SESSION_UNCONFIRMED);
});

it('keeps a status changed while the job was being scored again', async () => {
    let finish = (_: unknown) => {};
    s.analyze.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const result = await open(scored);
    let run: Promise<unknown>;
    act(() => { run = result.current.handleAnalyzeJob(scored, { resumes: [], skills: [] }); });
    await act(async () => { await result.current.handleUpdateJob({ ...scored, status: 'applied' }); });
    await act(async () => { finish({ compatibilityScore: 90 }); await run; });
    expect(result.current.jobs[0]).toMatchObject({ status: 'applied', analysis: { compatibilityScore: 90 } });
});

it("keeps a job's questions and their answers when it is scored again", async () => {
    const questions = [{ requirement: 'G licence', question: 'Do you hold one?', answerId: 'a1' }, { requirement: 'Excel', question: 'Used Excel?' }];
    const asked = { ...scored, analysis: { ...scored.analysis, questions, cleanedDescription: 'Plan' } } as SavedJob;
    s.analyze.mockResolvedValue({ compatibilityScore: 90, cleanedDescription: 'Plan', distilledJob: {} });
    const result = await open(asked);
    await act(async () => { await result.current.handleAnalyzeJob(asked, { resumes: [], skills: [] }); });
    expect(s.update).toHaveBeenCalledWith(expect.objectContaining({ analysis: expect.objectContaining({ compatibilityScore: 90, questions }) }));
});

it('scores with the saved transcript', async () => {
    const transcript = { id: 't', semesters: [], dateUploaded: 1 };
    s.transcript.mockResolvedValue(transcript);
    s.analyze.mockResolvedValue({ compatibilityScore: 90 });
    const result = await open(scored);
    await act(async () => { await result.current.handleAnalyzeJob(scored, { resumes: [], skills: [] }); });
    expect(s.analyze.mock.calls[0][5]).toBe(transcript);
});

it('keeps the interest level and tailored resume Claude saved when it is scored again', async () => {
    const interest = { level: 'high', reason: 'You like planning.' };
    const tailored = { summary: 'Planner', bullets: { a: ['Planned routes'] }, counts: { a: 1 } };
    const job = { ...scored, ...fromCloudAnalysis({ compatibilityScore: 80, interest, tailored } as unknown as JobAnalysis) } as SavedJob;
    s.analyze.mockResolvedValue({ compatibilityScore: 90, distilledJob: {} });
    const result = await open(job);
    await act(async () => { await result.current.handleAnalyzeJob(job, { resumes: [], skills: [] }); });
    expect(toCloudAnalysis(s.update.mock.calls[0][0])).toMatchObject({ compatibilityScore: 90, interest, tailored });
});

it('keeps an edit made while a first analysis was failing', async () => {
    let fail = (_: Error) => {};
    s.analyze.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    const fresh = { ...scored, status: 'analyzing', analysis: undefined } as SavedJob;
    const result = await open(fresh);
    let run: Promise<unknown>;
    act(() => { run = result.current.handleAnalyzeJob(fresh, { resumes: [], skills: [] }).catch(() => {}); });
    await act(async () => { await result.current.handleUpdateJob({ ...fresh, contextNotes: 'Note' }); });
    await act(async () => { fail(new Error('busy')); await run; });
    expect(result.current.jobs[0]).toMatchObject({ status: 'error', contextNotes: 'Note' });
});

it('stores the whole posting, however long', async () => {
    const description = `${'Plan bus routes for the region. '.repeat(1000)}Apply by Friday.`;
    s.analyze.mockResolvedValue({ compatibilityScore: 90, distilledJob: {} });
    const result = await open({ ...scored, description });
    await act(async () => { await result.current.handleAnalyzeJob({ ...scored, description }, { resumes: [], skills: [] }); });
    expect(s.update.mock.calls[0][0].description).toBe(description);
});
