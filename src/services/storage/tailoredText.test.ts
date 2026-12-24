import { expect, it } from 'vitest';
import type { JobAnalysis, SavedJob } from '../../types';
import { fromCloudAnalysis, toCloudAnalysis } from './tailoredText';

const analysis = { compatibilityScore: 72 } as JobAnalysis;
const job = { id: '1', analysis } as SavedJob;
const tailored = { tailoredSummary: 'Planner', tailoredResumes: { a: ['Mapped'] }, tailorCounts: { a: 1 }, contextNotes: 'Mention the move' };

it('survives the trip to the database and back', () => {
    const stored = JSON.parse(JSON.stringify(toCloudAnalysis({ ...job, ...tailored })));
    expect(fromCloudAnalysis(stored)).toEqual({ analysis, ...tailored });
    expect(toCloudAnalysis(job)).toBe(analysis);
});

it("keeps this browser's copy only when the database never had one", () => {
    const local = { ...job, ...tailored };
    expect(fromCloudAnalysis(analysis, local)).toEqual({ analysis, ...tailored });
    const reset = JSON.parse(JSON.stringify(toCloudAnalysis({ ...job, tailorCounts: { a: 1 } })));
    expect(fromCloudAnalysis(reset, local).tailoredResumes).toBeUndefined();
});
