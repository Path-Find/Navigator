import { getUserFriendlyError } from '../../../utils/errorMessages';
import { useState, useCallback } from 'react';
import { generateTailoredSummary } from '../../../services/geminiService';
import { hasResumeEvidence } from '../../../services/ai/jobContext';
import { Storage } from '../../../services/storageService';
import { getJobRelevantResume } from '../utils/jobUtils';
import { getJobAiContext } from '../utils/jobAiContext';
import type { SavedJob } from '../types';
import type { ResumeProfile } from '../../resume/types';

export const useSummaryGeneration = (
    job: SavedJob,
    resumes: ResumeProfile[],
    onUpdateJob: (job: SavedJob) => void,
    showError: (msg: string) => void
) => {
    const [generatingSummary, setGeneratingSummary] = useState(false);

    const handleGenerateSummary = useCallback(async () => {
        const analysis = job.analysis;
        if (!analysis || generatingSummary) return;
        if (!hasResumeEvidence(resumes)) {
            showError('Please upload a resume first.');
            return;
        }

        setGeneratingSummary(true);
        try {
            const relevantResume = getJobRelevantResume(resumes, analysis);
            const summary = await generateTailoredSummary(
                getJobAiContext(job),
                relevantResume ? [relevantResume] : [],
                job.id
            );

            onUpdateJob(await Storage.patchJob(job, () => ({ tailoredSummary: summary })));
        } catch (err) {
            showError("Summary generation failed: " + getUserFriendlyError(err));
        } finally {
            setGeneratingSummary(false);
        }
    }, [job, resumes, generatingSummary, onUpdateJob, showError]);

    return {
        generatingSummary,
        handleGenerateSummary
    };
};
