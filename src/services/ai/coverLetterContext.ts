import type { ResumeProfile } from '../../types';

/** Tells the writer how confident the letter should sound for this match score. */
export const getFitNote = (score: number): string => score < 50
    ? `[FIT LEVEL: Low (${score}/100). Use a learning-trajectory framing — acknowledge the gap, lead with transferable skills and genuine interest. Do not overstate credentials.]`
    : score < 70
    ? `[FIT LEVEL: Moderate (${score}/100). Emphasize the strongest direct connections; be specific about what transfers and what will be learned on the job.]`
    : `[FIT LEVEL: Strong (${score}/100). Lead with the most compelling direct evidence; avoid generic language.]`;

/** Keep the summary and the blocks the analysis picked; keep everything when it picked none. */
export const focusResume = (resume: ResumeProfile, recommendedBlockIds: string[] = []): ResumeProfile => {
    const recommended = new Set(recommendedBlockIds);
    return recommended.size > 0
        ? { ...resume, blocks: resume.blocks.filter(block => block.type === 'summary' || recommended.has(block.id)) }
        : resume;
};
