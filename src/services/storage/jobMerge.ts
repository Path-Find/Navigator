import type { JobAnalysis, SavedJob } from '../../types';
import { carryOverUserInput } from '../../modules/job/utils/carryOver';
import { toSafeJob } from './safeRecords';

/** Compares as the database stores it: key order doesn't matter, and missing is the same as null. */
const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (!value || typeof value !== 'object') return value ?? null;
    return Object.fromEntries(Object.entries(value)
        .filter(([, item]) => item != null)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => [key, canonical(item)]));
};
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** What scoring wrote. The app never edits the rest: only Claude does, so the stored copy is always right. */
const scorePart = (analysis?: JobAnalysis) => analysis && { ...analysis, reaction: undefined, questions: undefined, matches: undefined, interest: undefined, tailored: undefined, contextNotes: undefined };

/** Copies from the screen have damaged fields filled in and stored ones don't, so both are before comparing. */
const sameScore = (a: SavedJob, b: SavedJob): boolean => sameValue(scorePart(toSafeJob(a).analysis), scorePart(toSafeJob(b).analysis));

/** One entry per resume block, so rewording one here keeps another reworded elsewhere. */
const mergeEntries = <T>(stored: Record<string, T> = {}, base: Record<string, T> = {}, next: Record<string, T> = {}): Record<string, T> | undefined => {
    const merged = { ...stored };
    for (const id of new Set([...Object.keys(base), ...Object.keys(next)])) {
        if (sameValue(base[id], next[id])) continue;
        if (id in next) merged[id] = next[id];
        else delete merged[id];
    }
    return Object.keys(merged).length > 0 ? merged : undefined;
};

const isScoring = (status?: string) => !status || ['analyzing', 'error', 'feed'].includes(status);

/** A job still being scored for the first time is stored as "saved". */
const storedStatus = (status?: string) => !status || status === 'analyzing' ? 'saved' : status;

const HANDLED = new Set(['analysis', 'tailoredResumes', 'tailorCounts', 'status', 'coverLetterCritique', 'updatedAt', '_synced']);
const FROM_SCORE = new Set(['position', 'company', 'location', 'roleId', 'fitScore']);

/**
 * Puts what changed between `base` and `next` onto `stored`, which may have changed elsewhere
 * since `base`. If both changed the same thing, the user's edit wins, but a score or status
 * the app set by itself doesn't.
 */
export const mergeJob = (stored: SavedJob, base: SavedJob, next: SavedJob): SavedJob => {
    const rescored = !sameScore(base, next);
    const scoredElsewhere = Boolean(stored.analysis) && !sameScore(stored, base);
    // Scored here for a posting that Claude has scored since: keep Claude's. For a new posting, use this one.
    const useScore = rescored && !(scoredElsewhere && stored.analysis?.compatibilityScore != null
        && stored.analysis.cleanedDescription === next.analysis?.cleanedDescription);

    const changed = Object.fromEntries(([...new Set([...Object.keys(base), ...Object.keys(next)])] as (keyof SavedJob)[])
        .filter(key => !HANDLED.has(key) && !(rescored && !useScore && FROM_SCORE.has(key)) && !sameValue(base[key], next[key]))
        .map(key => [key, next[key]])) as Partial<SavedJob>;

    const setByApp = next.status === 'analyzing' || next.status === 'error' || (isScoring(base.status) && next.status === 'saved');
    const useStatus = base.status !== next.status && !(setByApp && (scoredElsewhere || storedStatus(stored.status) !== storedStatus(base.status)));
    const useCritique = 'coverLetter' in changed || !sameValue(base.coverLetterCritique, next.coverLetterCritique);

    return {
        ...stored,
        ...changed,
        ...(useStatus && { status: next.status }),
        // A critique belongs to its letter.
        ...(useCritique && { coverLetterCritique: next.coverLetterCritique }),
        analysis: useScore ? next.analysis && carryOverUserInput(next.analysis, stored.analysis ?? next.analysis) : stored.analysis,
        tailoredResumes: mergeEntries(stored.tailoredResumes, base.tailoredResumes, next.tailoredResumes),
        tailorCounts: mergeEntries(stored.tailorCounts, base.tailorCounts, next.tailorCounts),
    };
};
