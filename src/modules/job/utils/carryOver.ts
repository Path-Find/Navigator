import type { JobAnalysis, JobQuestion } from '../types';
import { getHardEligibilityRequirements } from '../../../services/ai/jobContext';

const samePosting = (next: JobAnalysis, previous: JobAnalysis): boolean =>
    !previous.cleanedDescription || previous.cleanedDescription === next.cleanedDescription;

const keyOf = (value: string): string => value.trim().toLowerCase();

/**
 * The gap questions to keep when the app scores a job again. The app can't write new ones,
 * so an unchanged posting keeps its list as it is: a fresh read may only word things differently.
 * For a changed posting this follows `mergeQuestions` in `mcp/tools.ts`.
 */
const keepQuestions = (next: JobAnalysis, previous?: JobAnalysis): JobQuestion[] | undefined => {
    const earlier = previous?.questions;
    // Stay undefined: an empty list would tell the MCP server this job has no gaps.
    if (!earlier) return undefined;
    if (samePosting(next, previous)) return earlier;

    const asked = new Set([
        ...(next.distilledJob.requirements ?? []).filter(item => item.priority !== 'preferred').map(item => item.text),
        ...(next.distilledJob.requiredSkills ?? []).map(skill => skill.name),
    ].map(keyOf));
    const kept = earlier.filter(item => item.answerId || asked.has(keyOf(item.requirement)));
    const listed = new Set(kept.map(item => keyOf(item.requirement)));
    const newGates = getHardEligibilityRequirements(next.distilledJob).filter(gate => !listed.has(keyOf(gate)));
    return [...kept, ...newGates.map(gate => ({ requirement: gate, question: `Do you meet this requirement: ${gate}?` }))];
};

/**
 * A new score replaces the analysis, except for what the app can't produce itself. Interest and
 * matches were judged from the posting, so a changed one drops them, as `save_score` does. Tailored text isn't
 * here because the app keeps it on the job (see tailoredText.ts).
 */
export const carryOverUserInput = (next: JobAnalysis, previous?: JobAnalysis): JobAnalysis => ({
    ...next,
    reaction: previous?.reaction,
    questions: keepQuestions(next, previous),
    interest: previous && samePosting(next, previous) ? previous.interest : undefined,
    matches: previous && samePosting(next, previous) ? previous.matches : undefined,
});
