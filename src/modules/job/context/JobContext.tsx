import React, { createContext, useContext } from 'react';
import type { SavedJob, AppState } from '../../../types';
import { type UsageStats, type UsageLimitResult } from '../../../services/usageLimits';

import { useJobManager } from '../hooks/useJobManager';
import type { NotionApplication } from '../../../../api/_lib/notionApplications';

// Define the shape of the context
interface JobContextType {
    jobs: SavedJob[];
    activeJobId: string | null;
    activeJob: SavedJob | undefined;
    isLoading: boolean;
    usageStats: UsageStats;
    showUpgradeModal: boolean;
    upgradeModalData: UsageLimitResult | null;
    nudgeJob: SavedJob | null;
    dismissNudge: () => void;
    /** Notion rows by job ID, for statuses kept there. */
    notionApplications?: ReadonlyMap<string, NotionApplication>;

    // Actions
    setActiveJobId: (id: string | null) => void;
    handleUpdateJob: (job: SavedJob) => Promise<void>;
    handleJobCreated: (job: SavedJob) => Promise<boolean>;
    handleDraftApplication: (url: string) => Promise<void>;
    handleDeleteJob: (id: string) => void;
    handleAnalyzeJob: (job: SavedJob, contextState: { resumes: AppState['resumes'], skills: AppState['skills'] }) => Promise<SavedJob>;
    handlePromoteFromFeed: (jobId: string) => Promise<void>;
    handleSaveFromFeed: (jobId: string) => Promise<void>;
    closeUpgradeModal: () => void;
    checkAndConsumeAnalysis: () => Promise<UsageLimitResult>;
}

export const JobContext = createContext<JobContextType | undefined>(undefined);

export const useJobContext = () => {
    const context = useContext(JobContext);
    if (!context) {
        throw new Error('useJobContext must be used within a JobProvider');
    }
    return context;
};

export const JobProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const {
        jobs, activeJobId, activeJob, isLoading, usageStats,
        upgradeModalData, nudgeJob, setActiveJobId, handleUpdateJob,
        handleJobCreated, handleDraftApplication, handleDeleteJob,
        handleAnalyzeJob, handlePromoteFromFeed, handleSaveFromFeed,
        closeUpgradeModal, dismissNudge, checkAndConsumeAnalysis, notionApplications
    } = useJobManager();

    const value = React.useMemo(() => ({
        jobs, activeJobId, activeJob, isLoading, usageStats,
        upgradeModalData, nudgeJob, setActiveJobId, handleUpdateJob,
        handleJobCreated, handleDraftApplication, handleDeleteJob,
        handleAnalyzeJob, handlePromoteFromFeed, handleSaveFromFeed,
        closeUpgradeModal, dismissNudge, checkAndConsumeAnalysis, notionApplications,
        showUpgradeModal: !!upgradeModalData,
    }), [
        jobs, activeJobId, activeJob, isLoading, usageStats,
        upgradeModalData, nudgeJob, setActiveJobId, handleUpdateJob,
        handleJobCreated, handleDraftApplication, handleDeleteJob,
        handleAnalyzeJob, handlePromoteFromFeed, handleSaveFromFeed,
        closeUpgradeModal, dismissNudge, checkAndConsumeAnalysis, notionApplications
    ]);

    return (
        <JobContext.Provider value={value}>
            {children}
        </JobContext.Provider>
    );
};
