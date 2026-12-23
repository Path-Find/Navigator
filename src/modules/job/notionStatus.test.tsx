import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { NotionApplication } from '../../../api/_lib/notionApplications';
import type { SavedJob } from '../../types';

const state = vi.hoisted(() => ({ context: {} as Record<string, unknown>, load: vi.fn() }));
vi.mock('./context/JobContext', () => ({ useJobContext: () => state.context }));
vi.mock('../../services/notionApplicationsService', () => ({ loadNotionApplications: state.load }));
vi.mock('./hooks/useJobAnalysis', () => ({ useJobAnalysis: () => ({ analysisProgress: null }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ userTier: 'pro' }) }));
vi.mock('../../contexts/GlobalUIContext', () => ({ useGlobalUI: () => ({ setView: vi.fn() }) }));
vi.mock('../../contexts/ModalContext', () => ({ useModal: () => ({ openModal: vi.fn() }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({}) }));
vi.mock('../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: [] }) }));
vi.mock('../../services/storageService', () => ({ Storage: { getTargetJobs: () => new Promise(() => {}) } }));
vi.mock('./components/AnalysisTab', () => ({ AnalysisTab: () => null }));

import History from './History';
import { JobDetail } from './JobDetail';
import { useApplicationNudge } from './hooks/useApplicationNudge';
import { useNotionApplications } from './hooks/useNotionApplications';
import { formatCalendarDate } from './utils/calendarDate';

const job = (id: string, position: string, status: SavedJob['status']) => ({
    id, position, status, company: 'Metro', description: 'Plan', resumeId: 'r', dateAdded: 1, url: `https://jobs.example/?jobId=${id}`,
    analysis: { distilledJob: { roleTitle: position, companyName: 'Metro', keySkills: [], coreResponsibilities: [], applicationDeadline: null } },
}) as unknown as SavedJob;
const application: NotionApplication = {
    url: 'https://jobs.example/?jobId=1', pageUrl: 'https://notion.example/page', status: 'Screening',
    submitted: '2026-12-23', interview: null, decision: null,
};
const jobs = [job('1', 'Planner', 'saved'), job('2', 'Scheduler', 'applied')];

afterEach(() => { vi.unstubAllEnvs(); });

it("uses Notion's word, group and date in History, and leaves other jobs alone", () => {
    state.context = { jobs, notionApplications: new Map([['1', application]]) };
    render(<MemoryRouter><History /></MemoryRouter>);
    expect(screen.getByText('Screening')).toBeInTheDocument();
    expect(screen.getByText('Applied Dec 23, 2026')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Interview (1)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Applied (1)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Saved' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'interview' } });
    expect(screen.getByText('Planner')).toBeInTheDocument();
    expect(screen.queryByText('Scheduler')).not.toBeInTheDocument();
});

it('shows a link to Notion instead of the status dropdown on a tracked job', () => {
    state.context = { activeJob: jobs[0], notionApplications: new Map([['1', application]]) };
    render(<JobDetail />);
    expect(screen.getByRole('link', { name: 'Screening' })).toHaveAttribute('href', 'https://notion.example/page');
    expect(screen.queryByLabelText('Application status')).not.toBeInTheDocument();
    expect(screen.getByText('Applied Dec 23, 2026')).toBeInTheDocument();
});

it('keeps the dropdown on a job with no row', () => {
    state.context = { activeJob: jobs[1], notionApplications: new Map() };
    render(<JobDetail />);
    expect(screen.getByLabelText('Application status')).toHaveValue('applied');
    expect(screen.queryByText(/^Applied [A-Z]/)).not.toBeInTheDocument();
});

it.each(['Pacific/Pago_Pago', 'Pacific/Kiritimati'])('writes the same calendar date in %s', zone => {
    vi.stubEnv('TZ', zone);
    expect(formatCalendarDate('2026-12-23')).toBe('Dec 23, 2026');
});

it('looks jobs up once per account without putting anything on them', async () => {
    state.load.mockReset().mockResolvedValue([application]);
    const before = structuredClone(jobs);
    const { result, rerender } = renderHook(({ user, list }) => useNotionApplications(user, list), { initialProps: { user: 'me' as string | null, list: jobs } });
    expect(result.current.notionSettled).toBe(false);
    await waitFor(() => expect(result.current.notionSettled).toBe(true));
    rerender({ user: 'me', list: [...jobs] });
    expect([...result.current.notionApplications]).toEqual([['1', application]]);
    expect(jobs).toEqual(before);
    expect(state.load).toHaveBeenCalledOnce();

    state.load.mockReturnValue(new Promise(() => {}));
    rerender({ user: 'other', list: jobs });
    expect(result.current.notionApplications.size).toBe(0);
});

it('falls back to no rows when they cannot be read', async () => {
    state.load.mockReset().mockResolvedValue(null);
    const { result } = renderHook(() => useNotionApplications('me', jobs));
    await waitFor(() => expect(result.current.notionSettled).toBe(true));
    expect(result.current.notionApplications.size).toBe(0);
});

it('does not ask about a job whose status is kept in Notion', async () => {
    const tracked = new Map([['1', application]]);
    const applied = [job('1', 'Planner', 'applied'), job('2', 'Scheduler', 'applied')];
    const { result } = renderHook(() => useApplicationNudge(applied, false, tracked));
    await waitFor(() => expect(result.current.nudgeJob?.id).toBe('2'));
});
