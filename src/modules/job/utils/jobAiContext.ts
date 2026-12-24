import { formatParsedJobContext } from '../../../services/geminiService';
import { MAX_AI_POSTING_LENGTH } from '../../../services/ai/jobContext';
import type { SavedJob } from '../types';

/** The job as the AI should read it: the parsed details, or the posting itself when there are none. */
export const getJobAiContext = (
    job: SavedJob,
    academicEvidence: string[] = job.analysis?.selectedAcademicEvidence || []
): string => {
    const parsed = job.analysis?.distilledJob;
    // A damaged or unscored analysis has only the title and company, which says less than the posting.
    const hasDetails = parsed?.keySkills?.length || parsed?.coreResponsibilities?.length || parsed?.requirements?.length;
    if (parsed && (hasDetails || !job.description)) return formatParsedJobContext(parsed, academicEvidence);

    return [
        job.description?.slice(0, MAX_AI_POSTING_LENGTH) || `Role: ${job.position} at ${job.company}`,
        academicEvidence.length ? `Relevant Academic Evidence:\n${academicEvidence.map(item => `- ${item}`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
};
