import { getUserFriendlyError } from '../../../utils/errorMessages';
import { useState, useEffect, useCallback, useRef } from 'react';
import type { SavedJob, ResumeProfile, JobAnalysis, TargetJob, CoverLetterCritique, CoverLetterVariant } from '../../../types';
import { Logger } from '../../../utils/logger';
import { Storage } from '../../../services/storageService';
import { JobStorage } from '../../../services/storage/jobStorage';
import { watchEdits } from '../../../services/storage/unsavedEdits';
import type { UserTier } from '../../../types/app';
import { buildJobCandidateContext, deriveCoverLetterSignals, formatParsedJobContext, generateCoverLetter, generateCoverLetterWithQuality } from '../../../services/geminiService';
import { COVER_LETTER_PROMPTS } from '../../../prompts/coverLetter';
import { ArchetypeUtils } from '../../../utils/archetypeUtils';
import { TRACKING_EVENTS } from '../../../constants';
import { useToast } from '../../../contexts/ToastContext';
import { EventService } from '../../../services/eventService';
import { useNextGen } from '../../../hooks/useNextGen';
import { RdFeedbackService } from '../../../services/ai/rd/feedbackService';
import { RdStyleService } from '../../../services/ai/rd/styleService';
import { createCandidateEducationContext, formatCandidateProfileContext, formatJourneyContext, formatVerifiedSkills } from '../../../services/candidateProfileContext';
import { useUser } from '../../../contexts/UserContext';
import { useSkillContext } from '../../skills/context/SkillContext';
import { loadTranscriptForScoring } from '../utils/scoringTranscript';
import { hasResumeEvidence } from '../../../services/ai/jobContext';
import { focusResume, getFitNote, stringifyFocusedResume } from '../../../services/ai/coverLetterContext';
import { finalizeCoverLetterOutput, getHardEligibilityRequirements } from '../../../services/ai/jobAiService';

const AUTOSAVE_MS = 800;

type TypedText = Partial<Pick<SavedJob, 'coverLetter' | 'contextNotes'>>;

interface UseCoverLetterEditorProps {
    job: SavedJob;
    analysis: JobAnalysis;
    bestResume: ResumeProfile | undefined;
    userTier: UserTier;
    targetJobs: TargetJob[];
    onJobUpdate: (job: SavedJob) => void;
}

/** For one job at a time: give the component a key, so that another job starts fresh. */
export const useCoverLetterEditor = ({
    job,
    analysis,
    bestResume,
    userTier,
    targetJobs,
    onJobUpdate
}: UseCoverLetterEditorProps) => {
    const [generating, setGenerating] = useState(false);
    const [showContextInput, setShowContextInput] = useState(false);
    const [copiedState, setCopiedState] = useState<'cl' | null>(null);
    const [acknowledgedAiBan, setAcknowledgedAiBan] = useState(false);
    const [acknowledgedHardEligibility, setAcknowledgedHardEligibility] = useState(false);
    const [analysisProgress, setAnalysisProgress] = useState<string | null>(null);
    const [comparisonVersions, setComparisonVersions] = useState<CoverLetterVariant[] | null>(null);
    const [localJob, setLocalJob] = useState(job);
    // The letter on screen while it is being typed in. Changing it then would move the cursor.
    const [letterBeforeEdit, setLetterBeforeEdit] = useState<string | null>(null);
    const [generationStatus, setGenerationStatus] = useState<string | null>(null);
    const [generationProgress, setGenerationProgress] = useState(0);
    const isGenerating = generating;
    const { showError } = useToast();
    const isNextGen = useNextGen();
    const { user, fullName, coverLetterPreferences, journey } = useUser();
    const { skills } = useSkillContext();
    const hardEligibilityRequirements = getHardEligibilityRequirements(analysis.distilledJob);
    const hardEligibilityKey = hardEligibilityRequirements.join('|');
    const hasUnacknowledgedHardEligibility = hardEligibilityRequirements.length > 0 && !acknowledgedHardEligibility;

    useEffect(() => {
        setAcknowledgedHardEligibility(false);
    }, [job.id, hardEligibilityKey]);

    // Typed text that isn't saved yet.
    const typedRef = useRef<TypedText>({});
    const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
    const jobRef = useRef(job);
    const onJobUpdateRef = useRef(onJobUpdate);
    useEffect(() => { jobRef.current = job; }, [job]);
    useEffect(() => { onJobUpdateRef.current = onJobUpdate; });

    /** False if it couldn't be saved. */
    const saveTyped = useCallback(async (): Promise<boolean> => {
        clearTimeout(timerRef.current);
        const typed = { ...typedRef.current };
        const fields = Object.keys(typed) as (keyof TypedText)[];
        if (fields.length === 0) return true;
        // Onto the job as it is now, so nothing else changed since is put back.
        const updated = { ...jobRef.current, ...typed };
        jobRef.current = updated;
        onJobUpdateRef.current(updated);
        try {
            await Storage.updateJob(updated);
        } catch {
            showError('coverLetter' in typed ? 'Failed to save cover letter edits' : 'Failed to save context notes');
            return false;
        }
        fields.forEach(field => { if (typedRef.current[field] === typed[field]) delete typedRef.current[field]; });
        return true;
    }, [showError]);

    const saveSoon = useCallback((typed: TypedText) => {
        Object.assign(typedRef.current, typed);
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(saveTyped, AUTOSAVE_MS);
    }, [saveTyped]);

    // Leaving the page or opening another job cancels the timer, so save here.
    const saveTypedRef = useRef(saveTyped);
    useEffect(() => { saveTypedRef.current = saveTyped; }, [saveTyped]);
    useEffect(() => () => { void saveTypedRef.current(); }, []);
    useEffect(() => watchEdits({
        isUnsaved: () => Object.keys(typedRef.current).length > 0,
        beforeSignOut: { save: () => saveTypedRef.current(), what: 'your cover letter' },
    }), []);

    // Sync with parent when job prop changes. Tidying the letter is for display only: saving it
    // from here would replace a newer letter without the user having edited anything.
    useEffect(() => {
        const normalizedCoverLetter = job.coverLetter && fullName
            ? finalizeCoverLetterOutput(job.coverLetter, fullName, analysis.distilledJob)
            : job.coverLetter;
        const normalizedJob = normalizedCoverLetter !== job.coverLetter
            ? { ...job, coverLetter: normalizedCoverLetter }
            : job;
        setLocalJob({ ...normalizedJob, ...typedRef.current });
    }, [analysis.distilledJob, job, fullName]);

    const handleCopy = useCallback(async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            showError('Failed to copy cover letter');
            return;
        }
        setCopiedState('cl');
        setTimeout(() => setCopiedState(null), 2000);
        if (isNextGen && user) {
            void RdFeedbackService.captureArtifactUsage(user.id, {
                jobId: localJob.id,
                roleModelId: analysis.distilledJob?.canonicalTitle,
                promptVersion: localJob.promptVersion,
                styleCategory: localJob.coverLetterStyle,
                styleLabel: localJob.coverLetterStyleLabel,
                content: text,
                action: 'copy',
                sensitiveValues: [fullName, localJob.company, analysis.distilledJob?.canonicalTitle],
            });
        }
    }, [analysis.distilledJob?.canonicalTitle, fullName, isNextGen, localJob, user, showError]);

    const handleUpdateContext = useCallback((value: string) => {
        setLocalJob(current => ({ ...current, contextNotes: value }));
        saveSoon({ contextNotes: value });
    }, [saveSoon]);

    const handleGenerateCoverLetter = useCallback(async (critiqueContext?: string) => {
        if (hasUnacknowledgedHardEligibility) {
            showError('Please confirm the job eligibility requirements before generating a cover letter.');
            return;
        }

        if (!bestResume || !hasResumeEvidence([bestResume])) {
            showError("Please upload a resume first.");
            return;
        }

        setGenerating(true);
        setAnalysisProgress("Generating cover letter...");
        try {
            // First, so it can't land on top of the new letter.
            await saveTyped();
            setLetterBeforeEdit(null);
            // Build the smallest job context needed for writing. The parser already
            // extracted the job signal, so do not resend the raw posting by default.
            const transcript = await loadTranscriptForScoring();
            const liveAcademicEvidence = transcript && analysis.distilledJob
                ? buildJobCandidateContext([bestResume], skills, transcript, analysis.distilledJob).academicEvidence
                : analysis.selectedAcademicEvidence || [];
            const textToUse = formatParsedJobContext(analysis.distilledJob, liveAcademicEvidence);

            let finalContext = localJob.contextNotes;
            let instructions = analysis.coverLetterTailoringInstructions || analysis.tailoringInstructions || [];

            if (critiqueContext) {
                finalContext = critiqueContext;
                instructions = [...instructions, "CRITIQUE_FIX"];
            }

            // Inject fit level so the prompt can calibrate framing
            const score = analysis.compatibilityScore ?? 0;
            const fitNote = getFitNote(score);
            finalContext = finalContext ? `${fitNote}\n${finalContext}` : fitNote;

            // Trajectory Context
            let trajectoryContext = '';
            if (targetJobs.length > 0) {
                const mainGoal = targetJobs[0];
                const completedCount = mainGoal.roadmap?.filter((m: any) => m.status === 'completed').length || 0;
                const totalCount = mainGoal.roadmap?.length || 0;

                trajectoryContext = `I am currently pursuing a career pivot / growth path towards: ${mainGoal.title}.`;
                if (totalCount > 0) {
                    trajectoryContext += ` I have completed ${completedCount} out of ${totalCount} milestones in my 12 - month professional roadmap, including ${mainGoal.roadmap?.filter((m: any) => m.status === 'completed').map((m: any) => m.title).join(', ')}.`;
                }
            }

            // Historical Application Pattern (Archetypes)
            const allJobs = await JobStorage.getJobs();
            const archetypes = ArchetypeUtils.calculateArchetypes(allJobs);
            if (archetypes.length > 0) {
                const archetypesContext = `My established application pattern shows I am primarily targeting: ${archetypes.map((a: any) => a.name).join(', ')}.`;
                trajectoryContext = trajectoryContext ? `${trajectoryContext} ${archetypesContext}` : archetypesContext;
            }

            // Filter resume to only blocks the analysis flagged as relevant.
            // Always keep the summary block. Falls back to the closest matches if no recommendations.
            const focusedResume = focusResume(bestResume, analysis.recommendedBlockIds, textToUse);
            const candidateSignals = deriveCoverLetterSignals(bestResume, analysis.distilledJob);
            const profileForPrompt = transcript
                ? {
                    ...bestResume,
                    candidateProfile: {
                        ...(bestResume.candidateProfile || { signals: [], stories: [] }),
                        education: createCandidateEducationContext(transcript),
                    },
                }
                : bestResume;
            const candidateProfileContext = [
                formatCandidateProfileContext(profileForPrompt, textToUse),
                formatVerifiedSkills(skills, textToUse, stringifyFocusedResume(focusedResume)),
                formatJourneyContext(journey),
            ].filter(Boolean).join('\n\n');

            const isPro = ['pro', 'admin', 'tester'].includes(userTier);
            const canonicalTitle = analysis.distilledJob?.canonicalTitle;

            // Phase 3: Personalized Style Distillation
            let personalizedStyle = undefined;
            if (isNextGen && user) {
                setAnalysisProgress("Generating...");
                personalizedStyle = await RdStyleService.getPersonalizedStyle(user.id, 'cover_letter') || undefined;
            }

            const isComparisonTriggered = !critiqueContext && isPro && Math.random() < 0.1;

            if (isComparisonTriggered) {
                setAnalysisProgress("Generating...");
                const variants = Object.keys(COVER_LETTER_PROMPTS.COVER_LETTER.STYLE_MODULES).slice(0, 2);

                const results = await Promise.all(variants.map(v =>
                    generateCoverLetter(textToUse, focusedResume, instructions || [], finalContext, v, trajectoryContext, localJob.id, canonicalTitle, personalizedStyle, fullName || undefined, coverLetterPreferences || undefined, candidateSignals, candidateProfileContext, analysis.distilledJob)
                ));

                setComparisonVersions(results);
                return;
            }

            if (isPro) {
                const result = await generateCoverLetterWithQuality(
                    textToUse,
                    focusedResume,
                    instructions,
                    userTier,
                    finalContext,
                    (msg: string, step?: number, total?: number) => {
                        setAnalysisProgress(msg);
                        setGenerationStatus(msg);
                        if (step && total) {
                            setGenerationProgress(Math.round((step / total) * 100));
                        }
                    },
                    trajectoryContext,
                    localJob.id,
                    canonicalTitle,
                    personalizedStyle,
                    fullName || undefined,
                    score,
                    coverLetterPreferences || undefined,
                    candidateSignals,
                    candidateProfileContext,
                    analysis.distilledJob
                );

                await saveTyped();
                const updated = await Storage.patchJob(localJob, () => ({
                    coverLetter: result.text,
                    initialCoverLetter: result.text,
                    promptVersion: result.promptVersion,
                    coverLetterStyle: result.styleCategory,
                    coverLetterStyleLabel: result.styleLabel,
                    coverLetterCritique: result.critique ? {
                        decision: result.decision as CoverLetterCritique['decision'],
                        feedback: result.critique.feedback,
                        strengths: result.critique.strengths
                    } : {
                        decision: result.decision as CoverLetterCritique['decision'],
                        feedback: [],
                        strengths: []
                    },
                }));
                setLocalJob(updated);
                onJobUpdate(updated);
                EventService.trackUsage(TRACKING_EVENTS.COVER_LETTERS);

                Logger.log(`[Pro] Cover letter generated with decision: ${result.decision} (${result.attempts} attempts)`);

                if (isNextGen && user) {
                    RdFeedbackService.captureSignal(user.id, {
                        roleModelId: canonicalTitle,
                        signalType: 'implicit_usage',
                        context: 'cover_letter',
                        inputPromptVersion: result.promptVersion,
                        outputContent: { text: result.text, decision: result.decision },
                        metadata: {
                            job_id: localJob.id,
                            style_category: result.styleCategory,
                            style_label: result.styleLabel,
                        }
                    }, [fullName, localJob.company, canonicalTitle]);
                }
            } else {
                const { text: letter, promptVersion, styleCategory, styleLabel } = await generateCoverLetter(
                    textToUse,
                    focusedResume,
                    instructions,
                    finalContext,
                    undefined,
                    trajectoryContext,
                    localJob.id,
                    canonicalTitle,
                    undefined,
                    fullName || undefined,
                    coverLetterPreferences || undefined,
                    candidateSignals,
                    candidateProfileContext,
                    analysis.distilledJob
                );

                await saveTyped();
                const updated = await Storage.patchJob(localJob, () => ({
                    coverLetter: letter,
                    initialCoverLetter: letter,
                    promptVersion: promptVersion,
                    coverLetterStyle: styleCategory,
                    coverLetterStyleLabel: styleLabel,
                    coverLetterCritique: undefined
                }));
                setLocalJob(updated);
                onJobUpdate(updated);
                EventService.trackUsage(TRACKING_EVENTS.COVER_LETTERS);
            }
        } catch (e) {
            console.error(e);
            showError(`Failed to generate cover letter: ${getUserFriendlyError(e)}`);
        } finally {
            setGenerating(false);
            setAnalysisProgress(null);
            setGenerationStatus(null);
            setGenerationProgress(0);
        }
    }, [bestResume, analysis, localJob, targetJobs, userTier, onJobUpdate, showError, isNextGen, user, fullName, coverLetterPreferences, journey, skills, hasUnacknowledgedHardEligibility, saveTyped]);

    const handleSelectVariant = useCallback(async (variant: CoverLetterVariant) => {
        const other = comparisonVersions?.find(v => v.promptVersion !== variant.promptVersion);

        const updated = {
            ...localJob,
            coverLetter: variant.text,
            initialCoverLetter: variant.text,
            promptVersion: variant.promptVersion,
            coverLetterStyle: variant.styleCategory,
            coverLetterStyleLabel: variant.styleLabel,
            // The old critique was about the letter this one replaces.
            coverLetterCritique: undefined,
        };

        setLocalJob(updated);
        onJobUpdate(updated);
        setComparisonVersions(null);
        try {
            await Storage.updateJob(updated);
        } catch {
            showError('Failed to save selected variant');
        }

        Storage.submitFeedback(localJob.id, 1, `ab_test_pick:${variant.promptVersion}_vs_${other?.promptVersion || 'none'}`);

        if (isNextGen && user) {
            // Log the Winner
            RdFeedbackService.captureSignal(user.id, {
                roleModelId: analysis.distilledJob?.canonicalTitle,
                signalType: 'explicit_approval',
                context: 'cover_letter',
                inputPromptVersion: variant.promptVersion,
                outputContent: variant.text,
                impactScore: 3, // Choice is a stronger signal than just a save
                metadata: {
                    job_id: localJob.id,
                    ab_test: true,
                    style_category: variant.styleCategory,
                    style_label: variant.styleLabel,
                    ...(other ? { comparison_variant: other.promptVersion } : {})
                }
            }, [fullName, localJob.company, analysis.distilledJob?.canonicalTitle]);

            // Log the Loser (implicit distance)
            if (other) {
                RdFeedbackService.captureSignal(user.id, {
                    roleModelId: analysis.distilledJob?.canonicalTitle,
                    signalType: 'explicit_correction',
                    context: 'cover_letter',
                    inputPromptVersion: other.promptVersion,
                    outputContent: other.text,
                    userCorrection: variant.text, // The winner is effectively the "correction" of the loser
                    impactScore: -1,
                    metadata: {
                        job_id: localJob.id,
                        ab_test_loss: true,
                        winner: variant.promptVersion,
                        style_category: other.styleCategory,
                        style_label: other.styleLabel,
                        winning_style_category: variant.styleCategory,
                    }
                }, [fullName, localJob.company, analysis.distilledJob?.canonicalTitle]);
            }
        }
    }, [isNextGen, user, analysis, comparisonVersions, localJob, onJobUpdate, showError, fullName]);

    const handleRejectVariants = useCallback(() => {
        setComparisonVersions(null);
        setGenerating(false);
        setAnalysisProgress(null);
    }, []);

    /** Saves the letter while it is being typed. */
    const handleTypeCoverLetter = useCallback((newText: string) => {
        setLetterBeforeEdit(before => before ?? localJob.coverLetter ?? '');
        saveSoon({ coverLetter: finalizeCoverLetterOutput(newText, fullName || undefined, analysis.distilledJob) });
    }, [analysis, fullName, localJob.coverLetter, saveSoon]);

    const handleEditCoverLetter = useCallback(async (newText: string) => {
        // Clicking in and out changes nothing, and the letter may have been replaced elsewhere since.
        if (letterBeforeEdit === null) return;
        const finalizedText = finalizeCoverLetterOutput(newText, fullName || undefined, analysis.distilledJob);
        setLetterBeforeEdit(null);
        setLocalJob(current => ({ ...current, coverLetter: finalizedText }));
        saveSoon({ coverLetter: finalizedText });
        const saved = await saveTyped();
        if (saved && finalizedText !== letterBeforeEdit && isNextGen && user && letterBeforeEdit) {
            RdFeedbackService.captureSignal(user.id, {
                roleModelId: analysis.distilledJob?.canonicalTitle,
                signalType: 'explicit_correction',
                context: 'cover_letter',
                inputPromptVersion: localJob.promptVersion,
                outputContent: localJob.initialCoverLetter || letterBeforeEdit,
                userCorrection: newText,
                impactScore: 2, // Manual edit implies the AI was close but needed refinement
                metadata: {
                    job_id: localJob.id,
                    ...(localJob.coverLetterStyle ? { style_category: localJob.coverLetterStyle } : {}),
                    ...(localJob.coverLetterStyleLabel ? { style_label: localJob.coverLetterStyleLabel } : {}),
                }
            }, [fullName, localJob.company, analysis.distilledJob?.canonicalTitle]);
        }
    }, [letterBeforeEdit, localJob, saveSoon, saveTyped, isNextGen, user, analysis, fullName]);

    return {
        generating,
        showContextInput,
        setShowContextInput,
        copiedState,
        analysisProgress,
        comparisonVersions,
        localJob,
        handleCopy,
        handleUpdateContext,
        handleGenerateCoverLetter,
        handleSelectVariant,
        handleRejectVariants,
        shownLetter: letterBeforeEdit ?? localJob.coverLetter,
        handleTypeCoverLetter,
        handleEditCoverLetter,
        saveTyped,
        generationStatus,
        generationProgress,
        isGenerating,
        acknowledgedAiBan,
        setAcknowledgedAiBan,
        hardEligibilityRequirements,
        acknowledgedHardEligibility,
        setAcknowledgedHardEligibility,
    };
};
