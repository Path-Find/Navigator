import type { ResumeProfile } from '../../types';
import { AI_CONTEXT_BUDGETS } from './contextBudgets';
import { stringifyProfile } from './jobContext';
import { selectRelevantResumeBlocks } from './resumeContext';

/** Tells the writer how confident the letter should sound for this match score. */
export const getFitNote = (score: number): string => score < 50
    ? `[FIT LEVEL: Low (${score}/100). Use a learning-trajectory framing — acknowledge the gap, lead with transferable skills and genuine interest. Do not overstate credentials.]`
    : score < 70
    ? `[FIT LEVEL: Moderate (${score}/100). Emphasize the strongest direct connections; be specific about what transfers and what will be learned on the job.]`
    : `[FIT LEVEL: Strong (${score}/100). Lead with the most compelling direct evidence; avoid generic language.]`;

/** Keep the summary and the blocks the analysis picked; when it picked none, the ones closest to the job. */
export const focusResume = (resume: ResumeProfile, recommendedBlockIds: string[] = [], jobContext = ''): ResumeProfile => {
    const kept = new Set(recommendedBlockIds.length > 0
        ? recommendedBlockIds
        : selectRelevantResumeBlocks(resume, jobContext).map(block => block.id));
    return { ...resume, blocks: resume.blocks.filter(block => block.type === 'summary' || kept.has(block.id)) };
};

/** Every block of a focused resume. Ranking them against the posting again would drop ones the analysis picked. */
export const stringifyFocusedResume = (resume: ResumeProfile): string =>
    stringifyProfile(resume, '', AI_CONTEXT_BUDGETS.broadResumeBlocks);
