import type { JobAnalysis, SavedJob } from '../../types';

/**
 * Tailored resume text has no database column, so it travels inside `analysis`.
 * The app keeps it on the job itself; these two convert between the shapes.
 */
export const toCloudAnalysis = (job: SavedJob): JobAnalysis | undefined => {
    if (!job.analysis) return undefined;
    const { tailoredSummary: summary, tailoredResumes: bullets, tailorCounts: counts } = job;
    if (!summary && !bullets && !counts) return job.analysis;
    return { ...job.analysis, tailored: { summary, bullets, counts } };
};

/** Rows from before this was stored have no `tailored`; keep this browser's copy for those. */
export const fromCloudAnalysis = (stored?: JobAnalysis | null, local?: SavedJob): Partial<SavedJob> => {
    if (!stored?.tailored) {
        return {
            analysis: stored ?? undefined,
            ...(local?.tailoredSummary && { tailoredSummary: local.tailoredSummary }),
            ...(local?.tailoredResumes && { tailoredResumes: local.tailoredResumes }),
            ...(local?.tailorCounts && { tailorCounts: local.tailorCounts }),
        };
    }
    const { tailored: { summary, bullets, counts }, ...analysis } = stored;
    return { analysis, tailoredSummary: summary, tailoredResumes: bullets, tailorCounts: counts };
};
