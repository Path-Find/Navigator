import type { JobAnalysis, SavedJob } from '../../types';

/**
 * Tailored resume text and the user's notes have no database column, so they travel inside
 * `analysis`. The app keeps them on the job itself; these two convert between the shapes.
 */
export const toCloudAnalysis = (job: SavedJob): JobAnalysis | undefined => {
    const { analysis, contextNotes, tailoredSummary: summary, tailoredResumes: bullets, tailorCounts: counts } = job;
    const extras: Partial<JobAnalysis> = {
        ...(analysis && (summary || bullets || counts) && { tailored: { summary, bullets, counts } }),
        // Cleared notes are stored as empty, so an older copy in another browser doesn't bring them back.
        ...(contextNotes !== undefined && { contextNotes }),
    };
    if (Object.keys(extras).length === 0) return analysis;
    return { ...analysis, ...extras } as JobAnalysis;
};

/** Rows from before these were stored don't have them; keep this browser's copy for those. */
export const fromCloudAnalysis = (stored?: JobAnalysis | null, local?: SavedJob): Partial<SavedJob> => {
    const { tailored, contextNotes = local?.contextNotes, ...rest } = stored ?? {};
    const { summary, bullets, counts } = tailored ?? { summary: local?.tailoredSummary, bullets: local?.tailoredResumes, counts: local?.tailorCounts };
    return {
        // Notes on a job that was never analysed must not look like an analysis.
        analysis: Object.keys(rest).length > 0 ? rest as JobAnalysis : undefined,
        ...(contextNotes !== undefined && { contextNotes }),
        ...((tailored || summary) && { tailoredSummary: summary }),
        ...((tailored || bullets) && { tailoredResumes: bullets }),
        ...((tailored || counts) && { tailorCounts: counts }),
    };
};
