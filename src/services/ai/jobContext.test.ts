import { describe, expect, it } from 'vitest';
import type { DistilledJob, ResumeProfile, Transcript } from '../../types';
import { buildJobCandidateContext, deriveCoverLetterSignals, detectAiBan, findEducationRequirements, normalizeJobRequirements, preCleanJobText, cleanJobText, MAX_AI_POSTING_LENGTH } from './jobContext';

describe('preCleanJobText', () => {
    it('keeps duties and long paragraphs that mention email, logos or a link', () => {
        const posting = [
            'Geological Assistant',
            'Strong technological skills',
            '- Email residents',
            'Respond to questions raised by members of the public via telephone, email or in-person site visits',
            `${'Plan bus routes for the region and report to council. '.repeat(12)}See www.example.com`,
            'Email: jobs@example.com',
        ].join('\n');
        expect(preCleanJobText(posting)).toBe(posting);
    });

    it('still drops page labels', () => {
        expect(preCleanJobText('Menu\nShare on LinkedIn\nEmail\nCompany logo\nApply now\n© 2026 City\nPlan routes')).toBe('Plan routes');
    });
});

it('trims a long posting for the AI, but not for reading', () => {
    const posting = `Menu\n${'Plan bus routes for the region.\n'.repeat(1000)}Apply by Friday`;
    expect(preCleanJobText(posting)).toHaveLength(MAX_AI_POSTING_LENGTH);
    expect(cleanJobText(posting)).toMatch(/^Plan bus[^]*Apply by Friday$/);
});

describe('detectAiBan', () => {
    it.each([
        'While our system includes AI-powered features, we do not use AI to screen, assess, or select applicants.',
        'The City does not use artificial intelligence in reviewing applications.',
    ])('ignores how the employer uses AI: %s', text => expect(detectAiBan(text).isBanned).toBe(false));

    it.each([
        'Do not use AI to write your application.',
        'We do not use AI to screen applicants. Applicants must not submit AI-generated cover letters.',
        'We ask that you do not use AI in your application.',
        'Use of ChatGPT is prohibited.',
    ])('still catches a ban: %s', text => expect(detectAiBan(text).isBanned).toBe(true));
});

it('does not turn a preferred requirement into a required one when a job is read back', () => {
    const once = normalizeJobRequirements({ requirements: [
        { text: 'Planning degree', category: 'education', priority: 'preferred' },
        { text: 'Valid G licence', category: 'other', priority: 'hard_gate' },
    ] });
    expect(normalizeJobRequirements(once).requirements).toEqual(once.requirements);
});

it('does not match a skill on a generic word', () => {
    const skill = (name: string) => ({ id: name, user_id: 'u', name, proficiency: 'comfortable' as const, created_at: '', updated_at: '' });
    const job = { roleTitle: 'Planner', companyName: 'City', keySkills: ['Data management', 'Excel'], coreResponsibilities: ['Support operations'] } as unknown as DistilledJob;
    const { prompt } = buildJobCandidateContext([], ['Inventory Management', 'Retail Operations', 'Microsoft Excel'].map(skill), null, job);
    expect(prompt).toContain('Microsoft Excel');
    expect(prompt).not.toMatch(/Inventory|Retail/);
});

describe('courses for a posting that asks for education', () => {
    const transcript: Transcript = {
        id: 't', university: 'Example University', program: 'Geography', dateUploaded: 1,
        semesters: [{ term: 'Fall', year: 2024, courses: [
            { code: 'STAT 200', title: 'Applied Statistics', credits: 3, grade: 'A' },
            { code: 'STAT 300', title: 'Spatial Statistics', credits: 3, grade: '' },
            { code: 'STAT 100', title: 'Intro Statistics', credits: 3, grade: 'W' },
            { code: 'GEOG 210', title: 'Field Methods', credits: 3, grade: 'B' },
        ] }],
    };
    const resume: ResumeProfile = { id: 'r', name: 'Resume', blocks: [
        { id: 'e', type: 'education', title: 'Bachelor of Geography', organization: 'Example University', dateRange: '2025', bullets: [], isVisible: true },
    ] };
    const evidence = (text: string) => buildJobCandidateContext([resume], [], transcript, {
        roleTitle: 'Senior Analyst', companyName: 'City', applicationDeadline: null, keySkills: ['Statistics'], coreResponsibilities: ['Work with internal teams'],
        requirements: [{ text, category: 'education', priority: 'required' }],
    }).academicEvidence;

    it('shows the ones in the subject it names, and labels unfinished ones', () => {
        expect(evidence("Bachelor's degree in statistics or a related field")).toEqual([
            'Applied Statistics (STAT 200) — A', 'Upcoming coursework (not yet completed): Spatial Statistics (STAT 300)',
        ]);
    });

    it.each(["Bachelor's degree or equivalent", 'Degree in geography or a related field', 'High school diploma'])('adds none for: %s', text => {
        expect(evidence(text).filter(item => /\d{3}/.test(item))).toEqual([]);
    });

    it('finds the education a posting asks for and nothing else', () => {
        expect(findEducationRequirements([
            'We offer training courses in safety.', 'Of course, a high degree of accuracy matters.', '5 years of planning experience.',
            'Completed courses in GIS are an asset. You will lead reviews.', '• Post-secondary education in planning and 5 years of transit experience',
        ].join('\n')).map(item => item.text)).toEqual(['Completed courses in GIS are an asset', 'Post-secondary education in planning and 5 years of transit experience']);
    });
});

it.each([
    ['Internal Auditor', false], ['International Programs Lead', false], ['Cooperative Housing Manager', false],
    ['Planning Intern', true], ['Internship, Planning', true], ['Co-op Planner', true], ['Undergraduate Research Assistant', true], ['Graduate Planner', true],
])('reads %s as an early-career role: %s', (roleTitle, early) => {
    const signals = deriveCoverLetterSignals({ id: 'r', name: 'Resume', blocks: [] }, { roleTitle } as DistilledJob);
    expect(signals.some(signal => signal.startsWith('EARLY-CAREER'))).toBe(early);
});
