import { expect, it } from 'vitest';
import type { JobAnalysis, SavedJob } from '../types';
import { toSafeJob } from '../../../services/storage/safeRecords';
import { MAX_AI_POSTING_LENGTH } from '../../../services/ai/jobContext';
import { getJobAiContext } from './jobAiContext';

const job = (analysis: unknown, description = 'Plan bus routes for the region.') => toSafeJob({ position: 'Planner', company: 'City', description, analysis } as SavedJob);
const details = { distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: ['GIS'] } };

it('sends the parsed details when there are any', () => {
    const context = getJobAiContext(job({ ...details, selectedAcademicEvidence: ['Statistics'] }));
    expect(context).toContain('GIS');
    expect(context).toContain('Statistics');
    expect(context).not.toContain('Plan bus routes');
    expect(getJobAiContext(job(details), ['Mapping'])).toContain('Mapping');
});

it.each([
    ['a damaged analysis', { compatibilityScore: 60 }],
    ['a job Claude has not scored', { awaitingClaude: true, distilledJob: { roleTitle: 'Planner', companyName: 'City', keySkills: [], coreResponsibilities: [] } as unknown as JobAnalysis['distilledJob'] }],
    ['no analysis', undefined],
])('sends the posting for %s, up to the limit', (_name, analysis) => {
    expect(getJobAiContext(job(analysis))).toBe('Plan bus routes for the region.');
    expect(getJobAiContext(job(analysis, 'Plan routes. '.repeat(5000)))).toHaveLength(MAX_AI_POSTING_LENGTH);
});

it('keeps the courses that fit when it sends the posting', () => {
    expect(getJobAiContext(job({}), ['Statistics'])).toBe('Plan bus routes for the region.\nRelevant Academic Evidence:\n- Statistics');
});

it('falls back to the title and company when there is no posting', () => {
    expect(getJobAiContext(job({}, ''))).toBe('Role: Planner at City');
    expect(getJobAiContext(job(undefined, ''))).toBe('Role: Planner at City');
});
