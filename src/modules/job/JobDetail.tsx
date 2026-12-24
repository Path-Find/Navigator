import { ERROR_MESSAGES, getUserFriendlyError } from '../../utils/errorMessages';
import React, { useState, useEffect } from 'react';
import { Storage } from '../../services/storageService';
import { useJobAnalysis } from './hooks/useJobAnalysis';
import { getBestResume, copyResumeToClipboard, getDeadlineInfo, canSeeExactScore, getScoreLabel, getScoreColorClasses } from './utils/jobUtils';
import {
    FileText, PenTool, ExternalLink,
    BookOpen, Sparkles, ChevronDown
} from 'lucide-react';

import { Button } from '../../components/ui/Button';

import { useToast } from '../../contexts/ToastContext';
import { DetailHeader } from '../../components/common/DetailHeader';
import { DetailTabs, type TabItem } from '../../components/common/DetailTabs';
import { DetailLayout } from '../../components/common/DetailLayout';
import { SharedPageLayout } from '../../components/common/SharedPageLayout';
import { toTitleCase } from '../../utils/stringUtils';

import { useJobContext } from './context/JobContext';
import { formatCalendarDate } from './utils/calendarDate';
import { useUser } from '../../contexts/UserContext';
import { useSkillContext } from '../skills/context/SkillContext';
import { useResumeContext } from '../resume/context/ResumeContext';
import { useGlobalUI } from '../../contexts/GlobalUIContext';
import { useModal } from '../../contexts/ModalContext';

// Extracted Components
import { JobProcessingState } from './components/JobProcessingState';
import { JobErrorState } from './components/JobErrorState';
import { ResumeSidebar } from './components/ResumeSidebar';
import { AnalysisTab } from './components/AnalysisTab';
import { ResumeTab } from './components/ResumeTab';
import { ProhibitionAlert } from './components/ProhibitionAlert';
import { JobPostTab } from './components/JobPostTab';
import { CoverLetterSidebar } from './components/CoverLetterSidebar';
import { CoverLetterTab } from './components/CoverLetterTab';
import { LocalizedErrorBoundary } from '../../components/common/LocalizedErrorBoundary';

// Types
import type { SavedJob } from './types';
import type { TargetJob } from '../../types/target';

export const JobDetail: React.FC = () => {
    const { 
        activeJob: job, 
        handleUpdateJob: onUpdateJob, 
        handleAnalyzeJob, 
        checkAndConsumeAnalysis,
        isLoading,
        notionApplications
    } = useJobContext();
    const { userTier } = useUser();
    const { skills: userSkills, hasSettled: skillsSettled } = useSkillContext();
    const { resumes, isLoading: isLoadingResumes, hasLoaded: resumesLoaded } = useResumeContext();
    const { setView } = useGlobalUI();
    const { openModal } = useModal();

    const onBack = () => setView('history');

    const { showSuccess, showError } = useToast();
    const [targetJobs, setTargetJobs] = useState<TargetJob[]>([]);
    type JobTab = 'analysis' | 'resume' | 'cover-letter' | 'interview' | 'job-post';
    const [activeTab, setActiveTab] = useState<JobTab>('analysis');
    const [generating, setGenerating] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [editUrl, setEditUrl] = useState(job?.url || '');
    const [manualText, setManualText] = useState(job?.description || '');

    useEffect(() => {
        Storage.getTargetJobs().then(setTargetJobs).catch(err => console.error('Failed to load goals:', err));
    }, []);

    // Fill the form once per job: the job may load after the first render, and
    // refilling whenever a field is empty would make it impossible to clear.
    const [formJobId, setFormJobId] = useState(job?.id);
    if (job && job.id !== formJobId) {
        setFormJobId(job.id);
        setManualText(job.description || '');
        setEditUrl(job.url || '');
    }

    const { analysisProgress } = useJobAnalysis(
        job!,
        resumes,
        userSkills,
        onUpdateJob,
        showError,
        (j) => handleAnalyzeJob(j, { resumes, skills: userSkills }),
        resumesLoaded && skillsSettled
    );

    // If we have an active ID but the job isn't in the list yet, we're likely still loading from storage
    if (!job && isLoading) {
        return <JobProcessingState job={null as any} analysisProgress="Loading your data..." onBack={onBack} />;
    }

    if (!job) {
        // Only return null if we're definitively done loading and still have no job
        return (
            <div className="flex flex-col items-center justify-center min-h-[80vh] px-6 bg-white dark:bg-neutral-950 text-center">
                <h2 className="text-2xl font-black text-neutral-900 dark:text-white mb-2 tracking-tight">Job not found</h2>
                <p className="text-neutral-500 dark:text-neutral-400 text-sm font-medium mb-8">
                    This job may have been removed, or the link is out of date.
                </p>
                <Button variant="secondary" onClick={onBack}>Back to jobs</Button>
            </div>
        );
    }

    const bestResume = getBestResume(resumes, job.analysis);
    const application = notionApplications?.get(job.id);

    const handleCopyResumeAction = async () => {
        setGenerating(true);
        try {
            if (await copyResumeToClipboard(job, bestResume)) showSuccess('Resume copied to clipboard!');
            else showError('Failed to copy resume');
        } catch {
            showError('Failed to copy resume');
        } finally {
            setGenerating(false);
        }
    };

    const handleManualRetry = async () => {
        if (!manualText.trim()) return;
        
        // 1. Check Limits First!
        const limitCheck = await checkAndConsumeAnalysis();
        if (!limitCheck.allowed) {
            // The upgrade modal will pop up automatically. Stop execution.
            return;
        }
        
        setRetrying(true);
        try {
            const updatedJob: SavedJob = {
                ...job,
                status: 'analyzing',
                description: manualText,
                url: editUrl || job.url,
            };
            await Storage.updateJob(updatedJob);
            onUpdateJob(updatedJob);
        } catch (err) {
            showError(`Failed to update job: ${getUserFriendlyError(err)}`);
        } finally {
            setRetrying(false);
        }
    };

    // Only these are about to be scored. Waiting on any other job would never end.
    if (!job.analysis && (job.status === 'saved' || job.status === 'analyzing')) {
        const resumesFailed = !resumesLoaded && !isLoadingResumes;
        return <JobProcessingState job={job} analysisProgress={resumesFailed ? ERROR_MESSAGES.RESUMES_NOT_LOADED : analysisProgress} onBack={onBack} />;
    }

    if (job.status === 'error') {
        return (
            <JobErrorState
                job={job}
                manualText={manualText}
                setManualText={setManualText}
                editUrl={editUrl}
                setEditUrl={setEditUrl}
                retrying={retrying}
                onBack={onBack}
                onManualRetry={handleManualRetry}
            />
        );
    }


    const tabs: TabItem[] = [
        { id: 'analysis', label: 'Analysis', icon: Sparkles },
        { id: 'resume', label: 'Resume', icon: FileText },
        { id: 'cover-letter', label: 'Cover Letter', icon: PenTool },
        { id: 'job-post', label: 'Posting', icon: BookOpen },
    ];

    const actionsMenu = (
        <div className="flex items-center gap-3">
            {job.analysis?.compatibilityScore != null && (
                <div className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-[10px] font-black border ${getScoreColorClasses(job.analysis.compatibilityScore)}`}>
                    <span className="opacity-50 tracking-tight">Match</span>
                    <div className="flex items-center gap-1.5">
                        {canSeeExactScore(userTier) && <>{job.analysis.compatibilityScore} <span className="opacity-30">·</span></>} {getScoreLabel(job.analysis.compatibilityScore)}
                    </div>
                </div>
            )}
            {application ? (
                // Changed in Notion only: an edit here would make the two disagree.
                <a
                    href={application.pageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs bg-neutral-100 dark:bg-white/5 border border-neutral-200 dark:border-white/10 rounded-xl px-3 py-1.5 font-semibold text-neutral-600 dark:text-neutral-300 transition-all hover:bg-neutral-200 dark:hover:bg-white/10"
                >
                    {application.status}
                </a>
            ) : (
                <div className="relative flex items-center">
                    <select aria-label="Application status"
                        value={job.status}
                        onChange={async (e) => {
                            const updated = { ...job, status: e.target.value as SavedJob['status'] };
                            onUpdateJob(updated);
                            try {
                                await Storage.updateJob(updated);
                            } catch {
                                showError('Failed to save status change');
                            }
                        }}
                        className="text-xs bg-neutral-100 dark:bg-white/5 border border-neutral-200 dark:border-white/10 rounded-xl pl-3 pr-7 py-1.5 font-semibold text-neutral-600 dark:text-neutral-300 focus:outline-none cursor-pointer appearance-none transition-all hover:bg-neutral-200 dark:hover:bg-white/10"
                    >
                        <option value="saved">Saved</option>
                        <option value="applied">Applied</option>
                        <option value="interview">Interview</option>
                        <option value="offer">Offer</option>
                        <option value="rejected">Rejected</option>
                        {job.status === 'ghosted' && <option value="ghosted">Ghosted</option>}
                    </select>
                    <ChevronDown className="absolute right-2 w-3 h-3 text-neutral-400 pointer-events-none" />
                </div>
            )}
            {job.url && (
                <Button aria-label="Open original posting"
                    variant="secondary"
                    size="sm"
                    icon={<ExternalLink className="w-4 h-4" />}
                    onClick={() => window.open(job.url, '_blank')}
                />
            )}
        </div>
    );

    return (
        <SharedPageLayout className="theme-job" spacing="none" maxWidth="6xl">
            <div className="bg-white dark:bg-neutral-900 min-h-screen flex flex-col">
                <DetailHeader
                    hideBack
                    title={toTitleCase(job.analysis?.distilledJob?.roleTitle || job.position || 'Job Detail')}
                    subtitle={
                        <div className="flex items-center flex-wrap gap-2 text-sm text-neutral-500 font-semibold">
                            <span>{toTitleCase(job.analysis?.distilledJob?.companyName || job.company || 'Unknown Company')}</span>
                            {job.analysis?.distilledJob?.location && (
                                <>
                                    <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                    <span>{job.analysis.distilledJob.location}</span>
                                </>
                            )}
                            {application?.submitted && (
                                <>
                                    <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                    <span>Applied {formatCalendarDate(application.submitted)}</span>
                                </>
                            )}
                            {job.analysis?.distilledJob?.referenceCode && (
                                <>
                                    <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                    <span>#{job.analysis.distilledJob.referenceCode}</span>
                                </>
                            )}
                            {job.analysis?.distilledJob?.salaryRange && (
                                <>
                                    <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{job.analysis.distilledJob.salaryRange}</span>
                                </>
                            )}
                            {(() => {
                                const deadlineInfo = getDeadlineInfo(job.analysis?.distilledJob?.applicationDeadline);
                                return deadlineInfo ? (
                                    <>
                                        <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                        <div className={`font-black ${deadlineInfo.style}`}>
                                            <span>{deadlineInfo.label}</span>
                                        </div>
                                    </>
                                ) : null;
                            })()}
                        </div>
                    }
                    onBack={onBack}
                />
                <DetailTabs
                    tabs={tabs}
                    activeTab={activeTab}
                    onTabChange={(id) => setActiveTab(id as JobTab)}
                    actions={actionsMenu}
                />

                <DetailLayout
                    sidebar={
                        activeTab === 'resume' ? (
                            <ResumeSidebar job={job} analysisProgress={analysisProgress} />
                        ) : activeTab === 'cover-letter' ? (
                            <CoverLetterSidebar job={job} />
                        ) : null
                    }
                >
                    <LocalizedErrorBoundary componentName={`${toTitleCase(activeTab)} Tab`}>
                        <div className="space-y-8">
                            {(activeTab === 'analysis' || activeTab === 'resume' || activeTab === 'cover-letter') && <ProhibitionAlert job={job} />}

                            {activeTab === 'analysis' && (
                                <AnalysisTab
                                    job={job}
                                    analysisProgress={analysisProgress}
                                    userTier={userTier}
                                    openModal={openModal}
                                />
                            )}

                            {activeTab === 'job-post' && <JobPostTab job={job} />}

                            {activeTab === 'resume' && (
                                <ResumeTab
                                    job={job}
                                    onUpdateJob={onUpdateJob}
                                    userTier={userTier}
                                    openModal={openModal}
                                    showSuccess={showSuccess}
                                    showError={showError}
                                    generating={generating}
                                    handleCopyResume={handleCopyResumeAction}
                                />
                            )}

                            {activeTab === 'cover-letter' && (
                                <CoverLetterTab
                                    job={job}
                                    bestResume={bestResume}
                                    userTier={userTier}
                                    targetJobs={targetJobs}
                                    onUpdateJob={onUpdateJob}
                                />
                            )}
                        </div>
                    </LocalizedErrorBoundary>
                </DetailLayout>
            </div>
        </SharedPageLayout>
    );
};

export default JobDetail;
