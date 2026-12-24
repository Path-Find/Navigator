import { getModel, callWithRetry, cleanJsonOutput } from "./aiCore";
import type { RetryProgressCallback } from "./aiCore";
import type {
    JobAnalysis,
    ResumeProfile,
    CustomSkill,
    DistilledJob,
    UserTier,
    Transcript
} from "../../types";
import { AI_MODELS, AI_TEMPERATURE, AGENT_LOOP, CURRENT_JOB_ANALYSIS_VERSION, USER_TIERS } from "../../constants";
import { JOB_ANALYSIS_PROMPTS, COVER_LETTER_PROMPTS, COVER_LETTER_STYLE_METADATA } from "../../prompts/index";
import { BucketStorage } from "../storage/bucketStorage";
import { toSafeAnalysis, toSafeReview } from '../storage/safeRecords';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import { formatCandidateProfileContext } from '../candidateProfileContext';
import { stringifyFocusedResume } from './coverLetterContext';
import {
    buildJobCandidateContext,
    checkKnownEmployerBan,
    cleanJobText,
    detectAiBan,
    finalizeGeneratedCoverLetter,
    hasResumeEvidence,
    normalizeJobRequirements,
    normalizeRecipientValue,
    preCleanJobText,
    sanitizeInput,
    stringifyProfile,
    type CoverLetterRecipient,
} from './jobContext';

export {
    buildJobCandidateContext,
    checkKnownEmployerBan,
    cleanCoverLetterOutput,
    deriveCoverLetterSignals,
    detectAiBan,
    finalizeCoverLetterOutput,
    finalizeGeneratedCoverLetter,
    formatParsedJobContext,
    getHardEligibilityRequirements,
    type CoverLetterRecipient,
    type JobCandidateContext,
} from './jobContext';

const parseJobInfo = async (
    rawJobText: string,
    onProgress?: RetryProgressCallback
): Promise<{ distilledJob: DistilledJob; cleanedDescription: string }> => {
    // Basic cleanup to prevent AI confusion on junk website headers
    const cleanedText = preCleanJobText(rawJobText);

    // isAiBanned is detected deterministically before this call — no need to ask the AI.
    // It reads the whole posting, since a ban is often at the end.
    const aiBan = detectAiBan(cleanJobText(rawJobText));

    const extractionPrompt = JOB_ANALYSIS_PROMPTS.JOB_FIT_ANALYSIS.PARSE(cleanedText);

    return callWithRetry(async (metadata) => {
        const model = await getModel({ task: 'extraction' });
        const response = await model.generateContent({
            contents: [{ role: "user", parts: [{ text: extractionPrompt }] }],
            generationConfig: {
                temperature: AI_TEMPERATURE.STRICT,
                responseMimeType: "application/json",
            }
        });
        metadata.token_usage = response.response.usageMetadata;
        const result = JSON.parse(cleanJsonOutput(response.response.text())) as Partial<DistilledJob> & Record<string, unknown>;
        // Text scan + known-employer list — text scan wins if both fire
        const employerBan = checkKnownEmployerBan(typeof result.companyName === 'string' ? result.companyName : '');
        const finalBan = aiBan.isBanned ? aiBan : employerBan;
        const distilledJob: DistilledJob = {
            ...result,
            companyName: typeof result.companyName === 'string' ? result.companyName : '',
            roleTitle: typeof result.roleTitle === 'string' ? result.roleTitle : '',
            recipientName: normalizeRecipientValue(result.recipientName) || null,
            recipientTitle: normalizeRecipientValue(result.recipientTitle) || null,
            applicationDeadline: typeof result.applicationDeadline === 'string' ? result.applicationDeadline : null,
            keySkills: Array.isArray(result.keySkills)
                ? result.keySkills.filter((skill): skill is string => typeof skill === 'string')
                : [],
            coreResponsibilities: Array.isArray(result.coreResponsibilities)
                ? result.coreResponsibilities.filter((responsibility): responsibility is string => typeof responsibility === 'string')
                : [],
            coverLetterHooks: Array.isArray(result.coverLetterHooks)
                ? result.coverLetterHooks.filter((hook): hook is string => typeof hook === 'string')
                : [],
            ...normalizeJobRequirements(result),
            isAiBanned: finalBan.isBanned,
            aiBanReason: finalBan.reason || undefined,
        };
        return { distilledJob: toSafeAnalysis({ distilledJob }).distilledJob, cleanedDescription: cleanedText };
    }, { event_type: 'job_extraction', prompt: extractionPrompt, model: AI_MODELS.EXTRACTION, job_id: undefined }, undefined, undefined, onProgress);
};

/** The score as a number, also when it is written as "85" or "85%". */
const toScore = (value: unknown): number | undefined => {
    const score = typeof value === 'string' && /^\s*\d+(\.\d+)?\s*%?\s*$/.test(value) ? parseFloat(value) : value;
    return typeof score === 'number' && Number.isFinite(score) ? score : undefined;
};

export const analyzeJobFit = async (
    jobDescription: string,
    resumes: ResumeProfile[],
    userSkills: CustomSkill[] = [],
    onProgress?: RetryProgressCallback,
    jobId?: string,
    transcript?: Transcript | null,
    trajectoryContext?: string,
    abortSignal?: AbortSignal
): Promise<JobAnalysis> => {
    if (!hasResumeEvidence(resumes)) {
        const aiBan = detectAiBan(cleanJobText(jobDescription));
        return {
            analysisVersion: CURRENT_JOB_ANALYSIS_VERSION,
            distilledJob: {
                companyName: '',
                roleTitle: '',
                applicationDeadline: null,
                keySkills: [],
                coreResponsibilities: [],
                isAiBanned: aiBan.isBanned,
                aiBanReason: aiBan.reason || undefined,
            },
            cleanedDescription: preCleanJobText(jobDescription),
            reasoning: "Resume required for compatibility analysis. Please upload one to see strengths, weaknesses, and a match score.",
            strengths: [],
            weaknesses: [],
        };
    }

    if (onProgress) onProgress("Researching", 1, 6);

    if (onProgress) onProgress("Contextualizing", 2, 6);

    const parsed = await parseJobInfo(jobDescription, onProgress);
    const { roleTitle, keySkills, coreResponsibilities } = parsed.distilledJob;
    if (!roleTitle && !keySkills.length && !coreResponsibilities.length) {
        throw new Error("NOT_A_JOB: The posting has no role, skills or responsibilities.");
    }
    const candidateContext = buildJobCandidateContext(
        resumes,
        userSkills,
        transcript,
        parsed.distilledJob
    );

    if (onProgress) onProgress("Mapping", 3, 6);

    // 2. Fetch Bucket Guidelines - Skipping for now to keep performance high
    // We can re-integrate this if it's critical, but we'd want to do it inside the main prompt or via parallel fetch.

    const analysisPrompt = JOB_ANALYSIS_PROMPTS.JOB_FIT_ANALYSIS.SCORE(
        JSON.stringify(parsed.distilledJob, null, 2),
        candidateContext.prompt,
        trajectoryContext?.trim() || undefined
    );

    if (onProgress) onProgress("Benchmarking", 4, 6);

    const reply = await callWithRetry(async (metadata) => {
        // compatibilityScore is meant to be a consistent, comparable judgment across
        // postings — unlike cover letter generation/critique (which share this same
        // 'analysis' task tier and need creative variance), so it gets its own strict
        // temperature here rather than inheriting the tier default.
        const model = await getModel({ task: 'analysis', generationConfig: { responseMimeType: "application/json", temperature: AI_TEMPERATURE.STRICT }, signal: abortSignal });
        const response = await model.generateContent({ contents: [{ role: "user", parts: [{ text: analysisPrompt }] }] });
        metadata.token_usage = response.response.usageMetadata;
        return JSON.parse(sanitizeInput(cleanJsonOutput(response.response.text()))) as { compatibilityScore?: unknown } | null;
    }, { event_type: 'analysis', prompt: analysisPrompt, model: 'dynamic', job_id: jobId }, undefined, undefined, onProgress, abortSignal);

    if (onProgress) onProgress("Synthesizing", 5, 6);

    // Validation: If neither scoring nor parsing produced useful output, something went wrong.
    const compatibilityScore = toScore(reply?.compatibilityScore);
    if (compatibilityScore == null && !keySkills.length) {
        throw new Error("NOT_A_JOB: Analysis failed to generate meaningful insights. Please check if the source content is a valid job description.");
    }
    // Without a score the reply is unusable, and must not replace an earlier one.
    if (compatibilityScore == null) throw new Error(ERROR_MESSAGES.UNKNOWN_ERROR);

    if (onProgress) onProgress("Finalizing", 6, 6);

    const analysis = toSafeAnalysis({ ...reply, distilledJob: parsed.distilledJob });
    return {
        ...analysis,
        compatibilityScore,
        analysisVersion: CURRENT_JOB_ANALYSIS_VERSION,
        cleanedDescription: parsed.cleanedDescription,
        selectedAcademicEvidence: candidateContext.academicEvidence,
        bestResumeProfileId: analysis.bestResumeProfileId || resumes[0]?.id
    };
};

export const generateCoverLetter = async (
    jobDescription: string,
    selectedResume: ResumeProfile,
    tailoringInstructions: string[],
    additionalContext?: string,
    forceVariant?: string,
    trajectoryContext?: string,
    jobId?: string,
    canonicalTitle?: string,
    personalizedStyle?: string,
    candidateName?: string,
    coverLetterPreferences?: string,
    candidateSignals: string[] = [],
    candidateProfileContext?: string,
    recipient?: CoverLetterRecipient
): Promise<{
    text: string;
    promptVersion: string;
    styleCategory: typeof COVER_LETTER_STYLE_METADATA[keyof typeof COVER_LETTER_STYLE_METADATA]['category'];
    styleLabel: string;
    styleDescription: string;
}> => {
    const resumeText = stringifyFocusedResume(selectedResume);
    const styles = COVER_LETTER_PROMPTS.COVER_LETTER.STYLE_MODULES;
    const selectedPromptVersion = forceVariant && forceVariant in styles
        ? forceVariant as keyof typeof styles
        : 'v1_direct';
    const styleModule = styles[selectedPromptVersion];
    const styleMetadata = COVER_LETTER_STYLE_METADATA[selectedPromptVersion];

    // Fetch Bucket Strategy
    let bucketStrategy = undefined;
    if (canonicalTitle) {
        const bucket = await BucketStorage.getBucket(canonicalTitle);
        bucketStrategy = bucket?.guidelines?.coverLetterStrategy;
    }

    // Phase 3: Personalized Style Injection
    const finalPersonalizedContext = personalizedStyle
        ? `${additionalContext || ''}\n\n[USER PERSONAL STYLE MODEL]: ${personalizedStyle}`
        : additionalContext;

    const selectedCandidateProfileContext = candidateProfileContext || formatCandidateProfileContext(selectedResume, jobDescription);
    const prompt = COVER_LETTER_PROMPTS.COVER_LETTER.GENERATE(styleModule, jobDescription, resumeText, tailoringInstructions, finalPersonalizedContext, trajectoryContext, bucketStrategy, undefined, coverLetterPreferences || undefined, candidateSignals, selectedCandidateProfileContext || undefined);

    return callWithRetry(async (metadata) => {
        const model = await getModel({ task: 'analysis', feature: 'cover_letter' });
        const response = await model.generateContent({ contents: [{ role: "user", parts: [{ text: prompt }] }] });
        metadata.token_usage = response.response.usageMetadata;
        return {
            text: finalizeGeneratedCoverLetter(sanitizeInput(response.response.text()), candidateName, recipient),
            promptVersion: selectedPromptVersion,
            styleCategory: styleMetadata.category,
            styleLabel: styleMetadata.label,
            styleDescription: styleMetadata.description,
        };
    }, { event_type: 'cover_letter', prompt, model: 'dynamic', job_id: jobId });
};

export const critiqueCoverLetter = async (
    jobDescription: string,
    coverLetter: string,
    resumeContext: string,
    jobId?: string
): Promise<{ decision: 'Reject' | 'Weak' | 'Average' | 'Strong' | 'Exceptional'; feedback: string[]; strengths: string[]; hallucinationAlerts: string[] }> => {
    const prompt = COVER_LETTER_PROMPTS.CRITIQUE_COVER_LETTER(jobDescription, coverLetter, resumeContext);
    return callWithRetry(async (metadata) => {
        const model = await getModel({ task: 'analysis', generationConfig: { responseMimeType: "application/json" }, feature: 'cover_letter' });
        const response = await model.generateContent({ contents: [{ role: "user", parts: [{ text: prompt }] }] });
        metadata.token_usage = response.response.usageMetadata;
        return toSafeReview({ feedback: [], strengths: [], hallucinationAlerts: [], ...JSON.parse(cleanJsonOutput(response.response.text())) });
    }, { event_type: 'critique', prompt, model: 'dynamic', job_id: jobId });
};

export const generateCoverLetterWithQuality = async (
    jobDescription: string,
    selectedResume: ResumeProfile,
    tailoringInstructions: string[],
    userTier: UserTier,
    additionalContext?: string,
    onProgress?: (message: string) => void,
    trajectoryContext?: string,
    jobId?: string,
    canonicalTitle?: string,
    personalizedStyle?: string,
    candidateName?: string,
    fitScore?: number,
    coverLetterPreferences?: string,
    candidateSignals: string[] = [],
    candidateProfileContext?: string,
    recipient?: CoverLetterRecipient
): Promise<{
    text: string;
    promptVersion: string;
    styleCategory: typeof COVER_LETTER_STYLE_METADATA[keyof typeof COVER_LETTER_STYLE_METADATA]['category'];
    styleLabel: string;
    styleDescription: string;
    /** Missing, like the critique, when the letter couldn't be reviewed. */
    decision?: string;
    attempts: number;
    critique?: { feedback: string[]; strengths: string[]; hallucinationAlerts: string[] }
}> => {

    // 1. Initial Draft
    if (onProgress) onProgress("Researching");
    // Simul-Research and Contextualize
    if (onProgress) onProgress("Contextualizing");

    // Resume/Job alignment
    if (onProgress) onProgress("Mapping");

    if (onProgress) onProgress("Drafting");
    // For an extreme mismatch, don't burn retry attempts on persuasion that's very
    // unlikely to work — go straight to an honestly-framed first draft instead of
    // waiting for the loop to exhaust retries before admitting the gap (see #197).
    const EXTREME_MISMATCH_THRESHOLD = 20;
    const isExtremeMismatch = typeof fitScore === 'number' && fitScore < EXTREME_MISMATCH_THRESHOLD;
    const initialContext = isExtremeMismatch
        ? `${additionalContext ? `${additionalContext}\n\n` : ''}STRICT INSTRUCTION: This role's compatibility score is extremely low (${fitScore}/100) — a large, hard-to-bridge gap exists. Do not attempt to persuade past it. Include one clear, plain-language sentence that honestly names the specific gap (e.g. missing credential, licence, or years of direct experience) rather than glossing over it. Lead with genuine transferable strengths, but stay honest about the mismatch.`
        : additionalContext;
    const write = (context?: string) =>
        generateCoverLetter(jobDescription, selectedResume, tailoringInstructions, context, undefined, trajectoryContext, jobId, canonicalTitle, personalizedStyle, candidateName, coverLetterPreferences, candidateSignals, candidateProfileContext, recipient);
    let result = await write(initialContext);
    let attempts = 1;

    const resumeContext = stringifyFocusedResume(selectedResume);
    // Once there is a letter, a later step that fails must not lose it.
    const orNull = <T>(step: Promise<T>): Promise<T | null> => step.catch(err => {
        console.error('Kept the cover letter as it was, because the next step failed:', err);
        return null;
    });
    const review = () => orNull(critiqueCoverLetter(jobDescription, result.text, resumeContext, jobId));

    const buildHonestyContext = (critique: { feedback: string[] }, attempts: number) => {
        const honestyInstruction = `
            FINAL ATTEMPT: this draft has not met the internal quality bar after ${attempts} attempts.
            CRITIQUE FEEDBACK: ${critique.feedback.join('; ')}
            STRICT INSTRUCTION: Stop attempting further persuasion. Include one clear, plain-language sentence that honestly names the specific gap identified above (e.g. a missing credential, licence, or years of direct experience) rather than glossing over it. The letter should read as self-aware about the gap, not falsely confident. Keep everything else about the letter's real strengths intact.
        `;
        return additionalContext ? `${additionalContext}\n\n${honestyInstruction}` : honestyInstruction;
    };

    // Free and Plus receive one quality check and one honest rewrite when needed.
    // This keeps the full multi-pass loop exclusive to Pro/Admin without shipping
    // an unchecked, overconfident letter on lower tiers.
    if (userTier === USER_TIERS.FREE || userTier === USER_TIERS.PLUS) {
        if (onProgress) onProgress('Critiquing');
        const critique = await review();
        if (!critique) return { ...result, attempts };
        const reviewed = { ...result, decision: critique.decision, attempts, critique };
        if (critique.decision === 'Strong' || critique.decision === 'Exceptional') return reviewed;

        if (onProgress) onProgress('Finalizing');
        const rewritten = await orNull(write(buildHonestyContext(critique, attempts)));
        return rewritten ? { ...rewritten, decision: critique.decision, attempts: attempts + 1, critique } : reviewed;
    }

    // Extreme mismatch: an honest admission of a ~5/100-fit gap will essentially
    // never score Strong/Exceptional no matter how it's rewritten, so looping through
    // full retries just burns cost for no realistic gain. Critique once for a real
    // decision label, then stop.
    if (isExtremeMismatch) {
        if (onProgress) onProgress('Critiquing');
        const critique = await review();
        return critique ? { ...result, decision: critique.decision, attempts, critique } : { ...result, attempts };
    }

    // 2. The Agent Loop (Pro/Admin only)
    let finalCritique: any = null;
    let currentDecision: 'Reject' | 'Weak' | 'Average' | 'Strong' | 'Exceptional' = 'Average';

    while (attempts <= AGENT_LOOP.MAX_RETRIES + 1) { // +1 for initial draft
        // Critique current draft
        if (onProgress) onProgress(`Critiquing`);
        const critique = await review();
        // An earlier draft's review says nothing about this one.
        if (!critique) return { ...result, attempts };
        finalCritique = critique;
        currentDecision = critique.decision;

        // Success condition: High confidence on spectrum
        if (currentDecision === 'Strong' || currentDecision === 'Exceptional') {
            break;
        }

        // Failure condition (Max retries reached): rather than silently shipping the
        // last unacknowledged draft, force one final rewrite that must honestly name
        // the gap the critique keeps flagging, instead of another persuasion attempt.
        if (attempts > AGENT_LOOP.MAX_RETRIES) {
            if (onProgress) onProgress(`Finalizing`);
            const rewritten = await orNull(write(buildHonestyContext(critique, attempts)));
            if (!rewritten) break;
            result = rewritten;
            attempts++;
            break;
        }

        // Regenerate with feedback
        if (onProgress) onProgress(`Polishing`);
        const improvementContext = `
            PREVIOUS DECISION: ${currentDecision}
            CRITIQUE FEEDBACK: ${critique.feedback.join('; ')}
            ${critique.hallucinationAlerts.length > 0 ? `HALLUCINATION WARNINGS: ${critique.hallucinationAlerts.join('; ')}` : ''}
            STRICT INSTRUCTION: Fix these specific issues. Do not regress on strengths. Ensure all claims are supported by the provided resume.
        `;

        // We append the critique to any existing context
        const newContext = additionalContext ? `${additionalContext}\n\n${improvementContext}` : improvementContext;

        const rewritten = await orNull(write(newContext));
        if (!rewritten) break;
        result = rewritten;
        attempts++;
    }

    return { ...result, decision: currentDecision, attempts, critique: finalCritique };
};

export const generateTailoredSummary = async (
    jobDescription: string,
    resumes: ResumeProfile[],
    jobId?: string
): Promise<string> => {
    const resumeContext = resumes.map(resume => stringifyProfile(resume, jobDescription)).join('\n---\n');
    const prompt = JOB_ANALYSIS_PROMPTS.TAILORED_SUMMARY(jobDescription, resumeContext);

    return callWithRetry(async (metadata) => {
        const model = await getModel({ task: 'extraction', generationConfig: { responseMimeType: "application/json" } });
        const response = await model.generateContent({ contents: [{ role: "user", parts: [{ text: prompt }] }] });
        metadata.token_usage = response.response.usageMetadata;
        const summary: unknown = JSON.parse(sanitizeInput(cleanJsonOutput(response.response.text())))?.summary;
        if (typeof summary !== 'string' || !summary.trim()) throw new Error(ERROR_MESSAGES.UNKNOWN_ERROR);
        return summary;
    }, { event_type: 'tailored_summary', prompt, model: AI_MODELS.EXTRACTION, job_id: jobId });
};
