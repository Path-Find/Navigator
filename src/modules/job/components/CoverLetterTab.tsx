import { useMemo } from 'react';
import { CoverLetterEditor } from '../CoverLetterEditor';
import type { SavedJob } from '../types';
import type { TargetJob } from '../../../types/target';
import type { ResumeProfile } from '../../resume/types';
import type { UserTier } from '../../../types/app';
import { toSafeAnalysis } from '../../../services/storage/safeRecords';

interface CoverLetterTabProps {
    job: SavedJob;
    bestResume?: ResumeProfile;
    userTier?: UserTier;
    targetJobs: TargetJob[];
    onUpdateJob: (job: SavedJob) => void;
}

export const CoverLetterTab: React.FC<CoverLetterTabProps> = ({
    job,
    bestResume,
    userTier,
    targetJobs,
    onUpdateJob
}) => {
    // For the editor only. On the job itself it would be saved as if the job had been analyzed.
    const analysis = useMemo(
        () => job.analysis ?? toSafeAnalysis(undefined, { position: job.position, company: job.company }),
        [job.analysis, job.position, job.company]
    );

    return (
        <div className="pb-8">
            <CoverLetterEditor
                key={job.id}
                job={job}
                analysis={analysis}
                bestResume={bestResume}
                userTier={userTier || 'free'}
                targetJobs={targetJobs}
                onJobUpdate={onUpdateJob}
            />
        </div>
    );
};
