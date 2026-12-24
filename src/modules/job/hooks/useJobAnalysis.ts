import { getUserFriendlyError } from '../../../utils/errorMessages';
import { useState, useCallback, useEffect, useRef } from 'react';
import { analyzeJobFit } from '../../../services/geminiService';
import { hasResumeEvidence } from '../../../services/ai/jobContext';
import { Storage } from '../../../services/storageService';

import type { SavedJob } from '../types';
import { carryOverUserInput } from '../utils/carryOver';
import { loadTranscriptForScoring } from '../utils/scoringTranscript';
import type { ResumeProfile } from '../../resume/types';
import type { CustomSkill } from '../../skills/types';

import { useNextGen } from '../../../hooks/useNextGen';
import { RdTrajectoryService } from '../../../services/ai/rd/trajectoryService';
import { useUser } from '../../../contexts/UserContext';
import { CURRENT_JOB_ANALYSIS_VERSION } from '../../../constants';

type AnalysisProgress = string | null;

const createAbortController = (existing: AbortController | null): AbortController => {
    if (existing) existing.abort();
    return new AbortController();
};

// Removed loadTranscriptFromCache as it's replaced by Storage.getTranscript()


const buildTrajectoryContext = async (
    userId: string,
    jobTitle: string,
    signal: AbortSignal
): Promise<string> => {
    if (signal.aborted) throw new Error("AbortError");

    const trajectory = await RdTrajectoryService.getTrajectoryProjection(userId, jobTitle);
    if (!trajectory) return '';

    return [
        `DIRECTION: ${trajectory.heading}`,
        `PATH: ${trajectory.archetypeShift.from} -> ${trajectory.archetypeShift.to}`,
        `GAPS: ${trajectory.trajectoryGap}`
    ].join('\n');
};

export const useJobAnalysis = (
    job: SavedJob | undefined,
    resumes: ResumeProfile[],
    userSkills: CustomSkill[],
    onUpdateJob: (job: SavedJob) => void,
    showError: (msg: string) => void,
    onAnalyzeJob?: (job: SavedJob) => Promise<SavedJob>,
    /** Whether `resumes` and `userSkills` have finished loading. */
    isReady = true
) => {
    const isNextGen = useNextGen();
    const { user } = useUser();
    const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgress>(null);
    const hasStartedAnalysis = useRef(false);
    const abortControllerRef = useRef<AbortController | null>(null);

    const performAnalysis = useCallback(async () => {
        if (!job) return;

        const controller = createAbortController(abortControllerRef.current);
        abortControllerRef.current = controller;
        const { signal } = controller;

        setAnalysisProgress("Preparing");

        try {
            if (onAnalyzeJob) {
                await onAnalyzeJob(job);
            } else {
                const transcript = await loadTranscriptForScoring();


                let trajectoryContext = '';
                if (isNextGen && user) {
                    setAnalysisProgress("Mapping Trajectory");
                    trajectoryContext = await buildTrajectoryContext(user.id, job.position, signal);
                }

                if (signal.aborted) throw new Error("AbortError");

                const result = await analyzeJobFit(
                    job.description || '',
                    resumes,
                    userSkills,
                    (msg) => setAnalysisProgress(msg),
                    job.id,
                    transcript,
                    trajectoryContext,
                    signal
                );

                const finalJob: SavedJob = { ...job, analysis: carryOverUserInput(result, job.analysis), status: 'saved' as const };
                await Storage.updateJob(finalJob);
                onUpdateJob(finalJob);
            }

            setAnalysisProgress(null);
        } catch (err) {
            const error = err as Error;
            console.error("useJobAnalysis performAnalysis caught an error:", error);
            if (error.message === 'AbortError' || error.message.includes('aborted')) return;
            setAnalysisProgress(null);
            showError("Analysis failed: " + getUserFriendlyError(error));
        } finally {
            if (abortControllerRef.current?.signal === signal) {
                abortControllerRef.current = null;
            }
        }
    }, [job, onAnalyzeJob, resumes, userSkills, onUpdateJob, showError, isNextGen, user]);

    useEffect(() => {
        if (!job) return;

        const isStale = Boolean(
            job.analysis && job.analysis.analysisVersion !== CURRENT_JOB_ANALYSIS_VERSION
        );
        // 0 is a real score, so only a missing one counts as unscored.
        const isHollow = job.status === 'saved' && !job.analysis?.awaitingClaude && (
            !job.analysis ||
            job.analysis.compatibilityScore == null ||
            isStale
        );
        if (job.status !== 'analyzing' && !isHollow) {
            hasStartedAnalysis.current = false;
            return;
        }

        // Scored any earlier, the job would be judged without them.
        if (!isReady) return;

        // Scoring would only say that a resume is required, so keep what is there until one is added.
        if (job.status !== 'analyzing' && job.analysis && !hasResumeEvidence(resumes)) {
            hasStartedAnalysis.current = false;
            return;
        }

        if ((job.status === 'analyzing' || isHollow) && !hasStartedAnalysis.current) {
            hasStartedAnalysis.current = true;
            setTimeout(() => performAnalysis(), 0);
        }

        return () => {
            if (abortControllerRef.current) abortControllerRef.current.abort();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job?.status, job?.analysis, performAnalysis, job?.id, isReady]);

    return {
        analysisProgress,
        performAnalysis
    };
};
