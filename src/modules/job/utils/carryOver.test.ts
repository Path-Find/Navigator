import { expect, it } from 'vitest';
import type { JobAnalysis, JobQuestion } from '../types';
import { carryOverUserInput } from './carryOver';

const analysis = (cleanedDescription: string, requirements: NonNullable<JobAnalysis['distilledJob']['requirements']>, questions?: JobQuestion[]): JobAnalysis => ({
    cleanedDescription, questions,
    distilledJob: { companyName: 'Metro', roleTitle: 'Planner', applicationDeadline: null, keySkills: [], coreResponsibilities: [], requirements },
});
const answered = { requirement: 'G licence', question: 'Licence?', answerId: 'a1' };
const excel = { requirement: 'Excel', question: 'Excel?' };
const french = { requirement: 'French', question: 'French?' };

it('keeps every question when the same posting is only worded differently', () => {
    const next = analysis('Posting', [{ text: 'Knows Excel', category: 'skill', priority: 'required' }]);
    expect(carryOverUserInput(next, analysis('Posting', [], [answered, excel])).questions).toEqual([answered, excel]);
});

it('follows a changed posting: keeps answers, drops what it no longer asks, adds new must-haves', () => {
    const next = analysis('New posting', [
        { text: 'excel', category: 'skill', priority: 'required' },
        { text: 'French', category: 'skill', priority: 'preferred' },
        { text: 'First aid certificate', category: 'hard_gate', priority: 'hard_gate' },
    ]);
    expect(carryOverUserInput(next, analysis('Posting', [], [answered, excel, french])).questions).toEqual([
        answered, excel, { requirement: 'First aid certificate', question: 'Do you meet this requirement: First aid certificate?' },
    ]);
});

it('leaves a job that never had a list without one', () => {
    expect(carryOverUserInput(analysis('Posting', []), analysis('Posting', [])).questions).toBeUndefined();
});

it('keeps the interest level and matches for the same posting and drops them for a changed one', () => {
    const interest = { level: 'high' as const, reason: 'You like planning.' };
    const matches = [{ requirement: 'Excel', strength: 'strong' as const, proof: [{ type: 'story' as const, id: 's1' }] }];
    const previous = { ...analysis('Posting', []), interest, matches };
    expect(carryOverUserInput(analysis('Posting', []), previous)).toMatchObject({ interest, matches });
    const changed = carryOverUserInput(analysis('New posting', []), previous);
    expect([changed.interest, changed.matches]).toEqual([undefined, undefined]);
});
