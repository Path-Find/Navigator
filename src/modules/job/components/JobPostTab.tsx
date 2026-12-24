import React from 'react';
import { Card } from '../../../components/ui/Card';
import { cleanJobText } from '../../../services/ai/jobContext';
import type { SavedJob } from '../types';

interface JobPostTabProps {
    job: SavedJob;
}

export const JobPostTab: React.FC<JobPostTabProps> = ({ job }) => {
    const scoredText = job.analysis?.cleanedDescription;

    return (
        <div className="pb-8">
            <Card variant="premium" className="p-6 border-accent-primary/10 shadow-neutral-500/5">
                <h3 className="text-xs font-bold text-neutral-500 dark:text-neutral-400 mb-6">Job Description</h3>
                <p className="text-sm text-neutral-700 dark:text-neutral-300 leading-relaxed whitespace-pre-wrap font-medium">
                    {/* The text used for scoring may be cut short. */}
                    {(scoredText && cleanJobText(job.description || '')) || scoredText || job.description}
                </p>
            </Card>
        </div>
    );
};
