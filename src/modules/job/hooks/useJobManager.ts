import { getUserFriendlyError, saveErrorMessage } from '../../../utils/errorMessages';
import { useState, useEffect, useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router';
import type { SavedJob, AppState } from '../../../types';
import { Storage } from '../../../services/storageService';
import { onJobSaveFailed } from '../../../services/storage/saveFailures';
import { analyzeJobFit } from '../../../services/geminiService';
import { ScraperService } from '../../../services/scraperService';
import type { UsageStats, UsageLimitResult } from '../../../services/usageLimits';
import { useToast } from '../../../contexts/ToastContext';
import { useUser } from '../../../contexts/UserContext';
import { ROUTES } from '../../../constants';
import { useNextGen } from '../../../hooks/useNextGen';
import { RdFeedbackService } from '../../../services/ai/rd/feedbackService';

import { useApplicationNudge } from './useApplicationNudge';
import { useNotionApplications } from './useNotionApplications';
import type { NotionApplication } from '../../../../api/_lib/notionApplications';
import { useUsageLimits } from './useUsageLimits';
import { loadInitialJobsAndUsage } from './useJobManagerHelpers';
import { carryOverUserInput } from '../utils/carryOver';
import { loadTranscriptForScoring } from '../utils/scoringTranscript';

export interface UseJobManagerReturn {
    jobs: SavedJob[];
    activeJobId: string | null;
    activeJob: SavedJob | undefined;
    isLoading: boolean;
    usageStats: UsageStats;
    upgradeModalData: UsageLimitResult | null;
    nudgeJob: SavedJob | null;
    notionApplications: ReadonlyMap<string, NotionApplication>;
    setActiveJobId: Dispatch<SetStateAction<string | null>>;
    handleUpdateJob: (updatedJob: SavedJob) => Promise<void>;
    handleJobCreated: (newJob: SavedJob) => Promise<boolean>;
    handleDraftApplication: (url: string) => Promise<void>;
    handleDeleteJob: (id: string) => void;
    handleAnalyzeJob: (
        job: SavedJob,
        context: { resumes: AppState['resumes']; skills: AppState['skills'] }
    ) => Promise<SavedJob>;
    handlePromoteFromFeed: (jobId: string) => Promise<void>;
    handleSaveFromFeed: (jobId: string) => Promise<void>;
    closeUpgradeModal: () => void;
    checkAndConsumeAnalysis: () => Promise<UsageLimitResult>;
    dismissNudge: () => void;
}

export const useJobManager = (): UseJobManagerReturn => {
    const { user, isAdmin } = useUser();
    const { showInfo, showError } = useToast();
    const isNextGen = useNextGen();
    const navigate = useNavigate();

    const [jobs, setJobs] = useState<SavedJob[]>([]);
    const jobsRef = useRef<SavedJob[]>([]);
    useEffect(() => { jobsRef.current = jobs; }, [jobs]);

    const [activeJobId, setActiveJobId] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    // Usage & Limits
    const {
        usageStats,
        setUsageStats,
        upgradeModalData,
        checkAndConsumeAnalysis,
        refreshUsageStats,
        closeUpgradeModal
    } = useUsageLimits(user?.id ?? null, isAdmin);

    const { notionApplications, notionSettled } = useNotionApplications(user?.id ?? null, jobs);

    // Nudge Logic. It waits for Notion, so a job tracked there doesn't flash a reminder.
    const { nudgeJob, dismissNudge } = useApplicationNudge(jobs, isLoading || !notionSettled, notionApplications);

    // Before loading, which also sends anything still waiting.
    // Opening a page clears messages, and a new job's page opens as it is saved, so this waits for that.
    useEffect(() => onJobSaveFailed(message => { setTimeout(() => showError(message), 500); }), [showError]);

    // Initial Load Path
    useEffect(() => {
        let mounted = true;
        setIsLoading(true);

        const run = async () => {
            const { jobs: loadedJobs, stats } = await loadInitialJobsAndUsage({
                userId: user?.id ?? null,
                canSyncToCloud: Boolean(user),
                onShowError: showError,
                onShowInfo: showInfo
            });

            if (!mounted) return;

            if (loadedJobs.length) {
                setJobs(loadedJobs);
            }
            if (stats) {
                setUsageStats(stats);
            }
            setIsLoading(false);
        };

        run();

        return () => { mounted = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id]);

    const activeJob = jobs.find(j => j.id === activeJobId);

    const handleUpdateJob = useCallback(async (updatedJob: SavedJob) => {
        const oldJob = jobsRef.current.find(j => j.id === updatedJob.id);
        const statusChanged = oldJob && oldJob.status !== updatedJob.status;

        // Optimistic update
        setJobs(prev => prev.map(j => j.id === updatedJob.id ? updatedJob : j));

        try {
            await Storage.updateJob(updatedJob);

            if (isNextGen && user && statusChanged) {
                if (['applied', 'interview', 'offer', 'rejected', 'ghosted'].includes(updatedJob.status || '')) {
                    RdFeedbackService.captureOutcome(user.id, updatedJob.id, updatedJob.status!);
                }
            }
        } catch (err) {
            console.error("FAILED TO PERSIST JOB:", err);
            showError("Critical: Failed to save changes.");
        }
    }, [showError, isNextGen, user]);

    const handleAnalyzeJob = useCallback(async (job: SavedJob, { resumes, skills }: { resumes: AppState['resumes'], skills: AppState['skills'] }) => {
        const MAX_DESCRIPTION_CHARS = 25_000;
        let textToAnalyze = job.description || '';

        try {
            if (!textToAnalyze && job.url) {
                const scrapedText = await ScraperService.scrapeJobContent(job.url);
                if (scrapedText) textToAnalyze = scrapedText;
            }

            if (!textToAnalyze) throw new Error("No job description found.");

            if (textToAnalyze.length > MAX_DESCRIPTION_CHARS) {
                textToAnalyze = textToAnalyze.slice(0, MAX_DESCRIPTION_CHARS);
            }

            const analysis = await analyzeJobFit(
                textToAnalyze,
                resumes,
                skills,
                async (msg, step, total) => {
                    const progress = Math.round((step / total) * 100);
                    setJobs(prev => prev.map(j => j.id === job.id ? { ...j, progress, progressMessage: msg } : j));
                },
                job.id,
                await loadTranscriptForScoring()
            );

            const roleTitle = analysis.distilledJob?.roleTitle || job.position;

            // Analysis takes a while: keep anything changed since, such as the status.
            const current = jobsRef.current.find(j => j.id === job.id) ?? job;
            const inProgress = !current.status || ['analyzing', 'error', 'feed'].includes(current.status);
            const completedJob: SavedJob = {
                ...current,
                description: textToAnalyze,
                status: inProgress ? 'saved' : current.status,
                analysis: carryOverUserInput(analysis, current.analysis),
                position: roleTitle,
                company: analysis.distilledJob?.companyName || current.company,
                roleId: analysis.distilledJob?.canonicalTitle || current.roleId,
                progress: 100,
                progressMessage: 'Analysis complete!'
            };

            await handleUpdateJob(completedJob);
            return completedJob;
        } catch (err) {
            const errorMessage = getUserFriendlyError(err);
            if (job.status !== 'analyzing' && job.analysis?.compatibilityScore != null) {
                // A failed re-score: keep the score they already had.
                setJobs(prev => prev.map(j => j.id === job.id ? { ...j, progress: undefined, progressMessage: undefined } : j));
                throw err;
            }
            const current = jobsRef.current.find(j => j.id === job.id) ?? job;
            const failedJob = { ...current, status: 'error' as const, progress: 0, progressMessage: errorMessage };
            await handleUpdateJob(failedJob);
            throw err;
        }
    }, [handleUpdateJob]);

    const handleJobCreated = useCallback(async (newJob: SavedJob): Promise<boolean> => {
        const limitCheck = await checkAndConsumeAnalysis();
        if (!limitCheck.allowed) return false;

        await Storage.addJob(newJob);
        setJobs(prev => {
            const exists = prev.some(j => j.id === newJob.id);
            if (exists) return prev;
            return [newJob, ...prev];
        });
        setActiveJobId(newJob.id);
        navigate(ROUTES.JOB_DETAIL.replace(':id', newJob.id));

        await refreshUsageStats();
        return true;
    }, [checkAndConsumeAnalysis, refreshUsageStats, navigate]);

    const handleSaveFromFeed = useCallback(async (jobId: string) => {
        const job = jobsRef.current.find(j => j.id === jobId);
        if (!job) return;

        const updatedJob: SavedJob = {
            ...job,
            status: 'saved' as const,
        };

        await Storage.updateJob(updatedJob);
        setJobs(prev => prev.map(j => j.id === jobId ? updatedJob : j));
        showInfo("Saved to your history!");
    }, [showInfo]);

    const handlePromoteFromFeed = useCallback(async (jobId: string) => {
        const job = jobsRef.current.find(j => j.id === jobId);
        if (!job) {
            showError("Job not found in local state.");
            return;
        }

        const updatedJob: SavedJob = {
            ...job,
            status: 'analyzing' as const,
        };

        await Storage.updateJob(updatedJob);
        setJobs(prev => prev.map(j => j.id === jobId ? updatedJob : j));
        setActiveJobId(jobId);
        navigate(ROUTES.JOB_DETAIL.replace(':id', jobId));
        showInfo("Promoting job alert to application...");
    }, [navigate, showInfo, showError]);

    const handleDraftApplication = useCallback(async (url: string) => {
        const jobId = crypto.randomUUID();
        const now = Date.now();
        const newJob: SavedJob = {
            id: jobId,
            company: '',
            position: 'New Job',
            description: '',
            url,
            resumeId: 'master',
            dateAdded: now,
            updatedAt: now,
            status: 'analyzing' as const,
        };

        await Storage.addJob(newJob);
        setJobs(prev => [newJob, ...prev]);
        setActiveJobId(jobId);
        navigate(ROUTES.JOB_DETAIL.replace(':id', jobId));
        showInfo("Drafting your tailored application...");
    }, [navigate, showInfo]);

    const handleDeleteJob = useCallback((id: string) => {
        const removed = jobsRef.current.find(j => j.id === id);
        setJobs(prev => prev.filter(j => j.id !== id));
        Storage.deleteJob(id).catch(err => {
            console.error('Failed to delete job:', err);
            if (removed) setJobs(prev => prev.some(j => j.id === id) ? prev : [...prev, removed].sort((a, b) => b.dateAdded - a.dateAdded));
            showError(saveErrorMessage(err, "Couldn't delete that job. Please try again."));
        });
        setActiveJobId(prev => prev === id ? null : prev);
        navigate(ROUTES.HISTORY);
    }, [navigate, showError]);

    return {
        jobs,
        activeJobId,
        activeJob,
        isLoading,
        usageStats,
        upgradeModalData,
        nudgeJob,
        notionApplications,
        setActiveJobId,
        handleUpdateJob,
        handleJobCreated,
        handleDraftApplication,
        handleDeleteJob,
        handleAnalyzeJob,
        handlePromoteFromFeed,
        handleSaveFromFeed,
        closeUpgradeModal,
        checkAndConsumeAnalysis,
        dismissNudge
    };
};
