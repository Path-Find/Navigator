import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: null, fullName: me.fullName, coverLetterPreferences: '', journey: null }) }));
vi.mock('../../skills/context/SkillContext', () => ({ useSkillContext: () => ({ skills: [] }) }));

import { useCoverLetterEditor } from './useCoverLetterEditor';
import { Storage } from '../../../services/storageService';

const analysis = { compatibilityScore: 80, distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [], applicationDeadline: null } } as JobAnalysis;
const job = { id: 'job-1', position: 'Planner', company: 'City', description: 'Plan', dateAdded: 1, resumeId: 'primary', status: 'saved', analysis } as SavedJob;
const resume = { id: 'primary', name: 'Resume', blocks: [] } as ResumeProfile;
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

    it('shows a tidied letter without saving it over a newer one', async () => {
        me.fullName = 'Sam Lee';
        const written = { ...job, coverLetter: 'Letter' };
        const { result } = renderHook(() => useCoverLetterEditor({ job: written, analysis, bestResume: resume, userTier: 'free', targetJobs, onJobUpdate }));
        expect(result.current.localJob.coverLetter).toBe('Letter\nSam Lee');
        await act(async () => { await result.current.handleUpdateContext('Note'); });
        me.fullName = '';
        expect(Storage.updateJob).toHaveBeenCalledOnce();
        expect(Storage.updateJob).toHaveBeenCalledWith(expect.objectContaining({ contextNotes: 'Note', coverLetter: 'Letter' }));
    });
});
