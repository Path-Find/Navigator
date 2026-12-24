import { describe, expect, it } from 'vitest';
import type { JobAnalysis, ResumeProfile, SavedJob } from '../../types';
import { toSafeAnalysis, toSafeJob, toSafeProfile, toSafeTranscript } from './safeRecords';

const analysis: JobAnalysis = {
    analysisVersion: 1, compatibilityScore: 0, reasoning: 'Solid.', strengths: ['SQL'], weaknesses: [], recommendedBlockIds: ['b1'],
    distilledJob: {
        roleTitle: 'Planner', companyName: 'Metro', location: null, applicationDeadline: null, keySkills: ['SQL'], coreResponsibilities: ['Plan'],
        requiredSkills: [{ name: 'SQL', level: 'expert' }], coverLetterHooks: [], isAiBanned: false,
        requirements: [{ text: 'SQL', category: 'skill', priority: 'required' }],
    },
};
const transcript = {
    id: 't', program: 'Planning', cgpa: 3.8, dateUploaded: 1,
    semesters: [{ term: 'Fall', year: 2024, courses: [{ code: 'GEO 101', title: 'Maps', grade: '', credits: 0.5, term: 'Fall' }] }],
};
const profile: ResumeProfile = {
    id: 'primary', name: 'Primary', blocks: [], formAnswers: [{ id: 'f', question: 'Notice?', answer: 'Two weeks', note: 'Any' }],
    suggestedUpdates: [{ id: 'u', type: 'add', suggestion: 'Add', impact: 'High', source: 'Interview', dateAdded: 1 }],
    candidateProfile: {
        signals: [{ id: 's', key: 'boundary', value: 'No nights', source: 'user_setting', approvedAt: 1 }],
        stories: [{ id: 'y', text: 'Led a team', tags: ['lead'], source: 'general_interview', approvedAt: 1 }],
        facts: [{ id: 'k', category: 'preference', value: 'Hybrid', tags: [], source: 'profile_interview', sourceLabel: '', sourceVersion: '', status: 'confirmed', updatedAt: 1 }],
        availability: { city: 'Springfield', relocation: 'not_open', workArrangements: ['remote'], employmentTypes: [], startTiming: 'immediately', updatedAt: 1 },
        currentBlockIds: ['b1'],
    },
};

describe('complete records', () => {
    it('stay exactly as they are', () => {
        expect(toSafeAnalysis(analysis)).toEqual(analysis);
        expect(toSafeTranscript(transcript)).toEqual(transcript);
        expect(toSafeProfile(profile)).toEqual(profile);
        expect(Object.keys(toSafeProfile({ id: 'p', name: 'P', blocks: [] }))).toEqual(['id', 'name', 'blocks']);
    });

    it('leave a job without analysis alone, so it can still be scored', () => {
        const job = { id: '1', position: 'Planner', company: 'Metro' } as SavedJob;
        expect(toSafeJob(job)).toBe(job);
        const tailored = { ...job, tailoredResumes: { b1: ['Planned routes'] } };
        expect(toSafeJob(tailored)).toEqual(tailored);
    });
});

describe('damaged records', () => {
    it('have the lists in a letter review made safe to show', () => {
        const job = { id: '1', coverLetterCritique: { decision: 'Strong', feedback: 'Name the role' } } as unknown as SavedJob;
        expect(toSafeJob(job).coverLetterCritique).toEqual({ decision: 'Strong', feedback: ['Name the role'] });
        const old = { ...job, coverLetterCritique: 'Good letter' };
        expect(toSafeJob(old)).toEqual(old);
    });

    it('show the original bullets where a tailored entry is not a list', () => {
        const job = { id: '1', tailoredResumes: { b1: { bullets: ['Lost'] }, b2: 'Text', b3: [], b4: ['Planned routes', null] } } as unknown as SavedJob;
        expect(toSafeJob(job).tailoredResumes).toEqual({ b4: ['Planned routes'] });
    });

    it('show the original summary where the tailored one is not text', () => {
        const job = { id: '1', tailoredSummary: { text: 'Planner' } } as unknown as SavedJob;
        expect(toSafeJob(job).tailoredSummary).toBe('');
        expect(toSafeJob({ ...job, tailoredSummary: 'Planner' }).tailoredSummary).toBe('Planner');
    });

    it('give the same result when cleaned again', () => {
        const damaged = { strengths: 'SQL', reasoning: 4, distilledJob: { requiredSkills: [null, {}, { name: 'SQL' }], location: {}, keySkills: 'GIS' } };
        const safe = toSafeAnalysis(damaged);
        expect(safe).toMatchObject({ strengths: ['SQL'], reasoning: '4', distilledJob: { requiredSkills: [{ name: 'SQL' }], location: '', keySkills: ['GIS'], roleTitle: '' } });
        expect(toSafeAnalysis(safe)).toEqual(safe);
    });

    it('never have a score or version changed, which would score the job again', () => {
        expect(toSafeAnalysis({ compatibilityScore: 'high', analysisVersion: 1 })).toMatchObject({ compatibilityScore: 'high', analysisVersion: 1 });
    });

    it('never have the status, source or category of a fact changed', () => {
        const story = { id: 'y', text: 'Led', tags: [], result: 40, skills: 'GIS', from: { type: 'course', code: null, term: 2024 } };
        expect(toSafeProfile({ ...profile, candidateProfile: { stories: [story, { ...story, from: 'work' }] } } as unknown as ResumeProfile).candidateProfile?.stories).toEqual([
            { ...story, result: '40', skills: ['GIS'], from: { type: 'course', code: '', term: '2024' } },
            { ...story, result: '40', skills: ['GIS'], from: undefined },
        ]);
        const damaged = { ...profile, candidateProfile: { facts: [null, { id: 'k', value: 'Hybrid' }] } } as unknown as ResumeProfile;
        expect(toSafeProfile(damaged).candidateProfile?.facts).toEqual([{ id: 'k', value: 'Hybrid', tags: [] }]);
    });
});
