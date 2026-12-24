import { describe, expect, it } from 'vitest';
import { createCandidateEducationContext, deriveCandidateProfileInsights, educationCourseMatchesJob, formatCandidateProfileContext, formatVerifiedSkills, getCandidateProfileSourceVersion } from './candidateProfileContext';

describe('candidate profile prompt context', () => {
    it('keeps approved signals and only job-relevant stories', () => {
        const context = formatCandidateProfileContext({
            id: 'resume-1',
            name: 'Primary',
            blocks: [],
            candidateProfile: {
                signals: [{
                    id: 'signal-1',
                    key: 'career_stage',
                    value: 'Current student',
                    source: 'profile_interview',
                    approvedAt: 1,
                }],
                stories: [
                    { id: 'story-1', text: 'Built a planning project using ArcGIS.', tags: ['planning'], source: 'profile_interview', approvedAt: 1 },
                    { id: 'story-2', text: 'Led a retail team.', tags: ['retail'], source: 'general_interview', approvedAt: 1 },
                ],
            },
        }, 'student planning role ArcGIS');

        expect(context).toContain('Current student');
        expect(context).toContain('Built a planning project');
        expect(context).not.toContain('Led a retail team');
    });

    it('adds what came of a story, its skills and where it happened, and leaves older ones as they were', () => {
        const story = { tags: ['planning'], source: 'profile_interview' as const, approvedAt: 1 };
        const course = { id: 'c', code: 'PLAN 101', title: 'Transit Planning', term: 'Fall 2024', status: 'completed' as const, source: 'transcript' as const, sourceVersion: '1' };
        const from = { type: 'course' as const, code: 'PLAN 101', term: 'Fall 2024' };
        const profile = (status?: 'completed' | 'withdrawn') => ({
            id: 'r', name: 'Primary',
            blocks: [
                { id: 'b1', type: 'work' as const, title: 'Planner', organization: 'Metro', dateRange: '', bullets: [], isVisible: true },
                { id: 'b2', type: 'work' as const, title: 'Secret role', organization: '', dateRange: '', bullets: [], isVisible: false },
            ],
            candidateProfile: {
                signals: [],
                stories: [
                    { ...story, id: '1', text: 'Old planning story' },
                    { ...story, id: '2', text: 'Mapped stops', tags: [], result: 'Fixed 40', skills: ['Planning'], from: { type: 'entry' as const, id: 'b1' } },
                    { ...story, id: '3', text: 'Drew a map', from },
                    { ...story, id: '4', text: 'Hid it', from: { type: 'entry' as const, id: 'b2' } },
                ],
                ...(status && { education: { university: 'Example', courses: [{ ...course, status }], source: 'transcript' as const, sourceVersion: '1', capturedAt: 1 } }),
            },
        });
        const lines = (status?: 'completed' | 'withdrawn') => formatCandidateProfileContext(profile(status), 'planning', 9).split('\n').filter(line => /story|Mapped|Drew|Hid/.test(line));
        expect(lines('completed')).toEqual([
            '- Old planning story [tags: planning]',
            '- Mapped stops Result: Fixed 40 [skills: Planning] [from: Planner at Metro]',
            '- Drew a map [tags: planning] [from: course Transit Planning (PLAN 101, Fall 2024)]',
            '- Hid it [tags: planning]',
        ]);
        expect(lines()[2]).toBe('- Drew a map [tags: planning] [from: course PLAN 101, Fall 2024]');
        expect(lines('withdrawn')[2]).toBe('- Drew a map [tags: planning]');
    });

    it('writes the year of a term once', () => {
        const course = { code: 'PLAN 101', title: 'Transit Planning', grade: 'A', credits: 3 };
        const { courses } = createCandidateEducationContext({ id: 't', dateUploaded: 1, semesters: [
            { term: 'Fall 2024', year: 2024, courses: [course] }, { term: 'Winter', year: 2025, courses: [course] },
        ] });
        expect(courses.map(item => item.term)).toEqual(['Fall 2024', 'Winter 2025']);
    });

    it('filters unrelated approved signals, insights, and current entries', () => {
        const profile = {
            id: 'resume-filtering',
            name: 'Primary',
            blocks: [
                { id: 'planning', type: 'work' as const, title: 'Planning Assistant', organization: 'City', dateRange: '2024 - Present', bullets: [], isVisible: true },
                { id: 'retail', type: 'work' as const, title: 'Retail Supervisor', organization: 'Shop', dateRange: '2020 - 2023', bullets: [], isVisible: true },
            ],
            candidateProfile: {
                signals: [
                    { id: 'signal-planning', key: 'planning_focus', value: 'Urban planning and transit', source: 'profile_interview' as const, approvedAt: 1 },
                    { id: 'signal-retail', key: 'retail_focus', value: 'Retail operations', source: 'profile_interview' as const, approvedAt: 1 },
                ],
                stories: [],
                currentBlockIds: ['planning', 'retail'],
            },
        };

        const context = formatCandidateProfileContext(profile, 'transit planning role');

        expect(context).toContain('Urban planning and transit');
        expect(context).toContain('Current: Planning Assistant at City');
        expect(context).not.toContain('Retail operations');
        expect(context).not.toContain('Current: Retail Supervisor at Shop');
    });

    it('keeps only verified skills that match the job context', () => {
        const context = formatVerifiedSkills([
            { id: 'skill-1', user_id: 'user-1', name: 'ArcGIS', proficiency: 'comfortable', evidence: 'Verified in a skill interview', created_at: '', updated_at: '' },
            { id: 'skill-2', user_id: 'user-1', name: 'Baking', proficiency: 'expert', evidence: 'Verified in a skill interview', created_at: '', updated_at: '' },
        ], 'transportation planning ArcGIS');

        expect(context).toContain('ArcGIS');
        expect(context).not.toContain('Baking');
    });

    it.each([
        ['Spatial Methods', 'Make maps in ArcGIS', true], ['Spatial Methods', 'Handle registration and logistics', false],
        ['Urban Form', 'Work at full capacity', false], ['Land Use Law', 'Support the planners', true],
    ])('matches %s to "%s": %s', (title, job, fits) => {
        expect(educationCourseMatchesJob(title, job)).toBe(fits);
    });

    it('takes a passed interview as no evidence, for choosing skills and for describing them', () => {
        const skill = (name: string, more = '') => ({ id: name, user_id: 'user-1', name, proficiency: 'expert' as const, evidence: `Verified via unified AI interview. Demonstrated in 2/2 questions.${more}`, created_at: '', updated_at: '' });
        expect(formatVerifiedSkills([skill('Baking'), skill('ArcGIS'), skill('Excel', ' Built budget sheets.')], 'Answer questions and interview residents. Verified ArcGIS and Excel.'))
            .toBe('VERIFIED SKILLS:\n- ArcGIS (expert)\n- Excel (expert): Built budget sheets.');
    });

    it('keeps the skills the job names when there are more than fit', () => {
        const skill = (name: string, evidence = 'I handled transportation planning with maps') => ({ id: name, user_id: 'user-1', name, proficiency: 'comfortable' as const, evidence, created_at: '', updated_at: '' });
        const context = formatVerifiedSkills([...'ABCDEFGHIJ'].map(letter => skill(`${letter} Hobby`)).concat(skill('Microsoft Excel', '')), 'transportation planning with Microsoft Excel');
        expect(context.split('\n')[1]).toContain('Microsoft Excel');
        expect(formatVerifiedSkills([skill('Cash Handling', 'I trained staff to prevent theft')], 'Supervise staff and plan timetables')).toBe('');
    });

    it('keeps a skill used in the experience picked for the job, even if the posting never names it', () => {
        const skill = (name: string) => ({ id: name, user_id: 'user-1', name, proficiency: 'comfortable' as const, evidence: '', created_at: '', updated_at: '' });
        const loose = [...'ABCDEFGHI'].map(letter => skill(`${letter} Bookkeeping`));
        const context = formatVerifiedSkills([...loose, skill('SQL (Structured Query Language)'), skill('Baking')], 'bookkeeping role', 'Kept the club ledger in SQL');
        expect(context.split('\n')[1]).toContain('SQL');
        expect(context).not.toContain('Baking');
    });

    it('derives cautious observations without treating them as confirmed facts', () => {
        const insights = deriveCandidateProfileInsights({
            id: 'resume-1',
            name: 'Primary',
            blocks: [{
                id: 'education-1',
                type: 'education',
                title: 'Bachelor of Planning',
                organization: 'York University',
                dateRange: '2023 - Present',
                bullets: [],
                isVisible: true,
            }],
        });

        expect(insights.map(insight => insight.key)).toEqual(['possible_first_role', 'current_education']);
        expect(insights[0].value).toContain('may be');
        expect(insights[0].reason).toContain('no work-experience block');
        expect(insights[1].value).toContain('Bachelor of Planning at York University');
        expect(insights[1].reason).toContain('Bachelor of Planning at York University');
    });

    it('uses confirmed insights in prompts but excludes dismissed insights', () => {
        const profile = {
            id: 'resume-1',
            name: 'Primary',
            blocks: [],
            candidateProfile: {
                signals: [],
                stories: [],
                insights: [
                    { id: 'insight-1', key: 'current_education', value: 'Confirmed student context', reason: 'Resume dates', source: 'resume', status: 'confirmed', sourceVersion: 'current', updatedAt: 1 },
                    { id: 'insight-2', key: 'possible_first_role', value: 'Dismissed first-role context', reason: 'Resume structure', source: 'resume', status: 'dismissed', sourceVersion: 'current', updatedAt: 1 },
                ],
            },
        };
        profile.candidateProfile.insights[0].sourceVersion = getCandidateProfileSourceVersion(profile);
        profile.candidateProfile.insights[1].sourceVersion = profile.candidateProfile.insights[0].sourceVersion;
        const context = formatCandidateProfileContext(profile);

        expect(context).toContain('Confirmed student context');
        expect(context).not.toContain('Dismissed first-role context');
    });

    it('does not treat a year by itself as proof of current education', () => {
        const insights = deriveCandidateProfileInsights({
            id: 'resume-year-only',
            name: 'Primary',
            blocks: [{ id: 'education-1', type: 'education', title: 'Bachelor of Planning', organization: 'Example University', dateRange: '2026', bullets: [], isVisible: true }],
        });

        expect(insights).toEqual([{ key: 'possible_first_role', value: 'You may be early in your career or preparing for your first professional role.', reason: 'Your visible resume includes education or project evidence but no work-experience block.', source: 'resume', sourceVersion: getCandidateProfileSourceVersion({
            id: 'resume-year-only',
            name: 'Primary',
            blocks: [{ id: 'education-1', type: 'education', title: 'Bachelor of Planning', organization: 'Example University', dateRange: '2026', bullets: [], isVisible: true }],
        }) }]);
    });

    it('uses an explicit current flag when the resume has no current date wording', () => {
        const profile = {
            id: 'resume-current-flag',
            name: 'Primary',
            blocks: [{ id: 'education-1', type: 'education' as const, title: 'Bachelor of Planning', organization: 'Example University', dateRange: '2026', bullets: [], isVisible: true }],
            candidateProfile: { signals: [], stories: [], currentBlockIds: ['education-1'] },
        };

        expect(deriveCandidateProfileInsights(profile).map(insight => insight.key)).toEqual(['possible_first_role', 'current_education']);
    });

    it('turns a confirmed education observation into direct language', () => {
        const profile = {
            id: 'resume-education-confirmed',
            name: 'Primary',
            blocks: [{ id: 'education-1', type: 'education' as const, title: 'Bachelor of Planning', organization: 'York University', dateRange: '2023 - Present', bullets: [], isVisible: true }],
            candidateProfile: {
                signals: [],
                stories: [],
                insights: [{ id: 'insight-1', key: 'current_education' as const, value: 'You may currently be studying Bachelor of Planning at York University.', reason: 'Current dates', source: 'resume' as const, status: 'confirmed' as const, sourceVersion: '', updatedAt: 1 }],
            },
        };
        profile.candidateProfile.insights[0].sourceVersion = getCandidateProfileSourceVersion(profile);

        const context = formatCandidateProfileContext(profile);

        expect(context).toContain('Currently studying Bachelor of Planning at York University.');
        expect(context).not.toContain('You may currently be studying');
    });

    it('uses only selected resume block metadata for current entries', () => {
        const context = formatCandidateProfileContext({
            id: 'resume-priorities',
            name: 'Primary',
            blocks: [{ id: 'work-1', type: 'work', title: 'Planning Assistant', organization: 'Example City', dateRange: '2024 - Present', bullets: ['Sensitive resume evidence'], isVisible: true }],
            candidateProfile: { signals: [], stories: [], currentBlockIds: ['work-1'] },
        });

        expect(context).toContain('Current: Planning Assistant at Example City (2024 - Present)');
        expect(context).not.toContain('Sensitive resume evidence');
    });

    it('excludes confirmed observations when their resume evidence is stale', () => {
        const context = formatCandidateProfileContext({
            id: 'resume-1',
            name: 'Primary',
            blocks: [{ id: 'work-1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2025 - Present', bullets: ['Led planning work.'], isVisible: true }],
            candidateProfile: {
                signals: [],
                stories: [],
                insights: [{ id: 'insight-1', key: 'possible_first_role', value: 'Old observation', reason: 'Old resume', source: 'resume', status: 'confirmed', sourceVersion: 'old-version', updatedAt: 1 }],
            },
        });

        expect(context).not.toContain('Old observation');
    });

    it('keeps completed and upcoming course context explicitly separate', () => {
        const education = createCandidateEducationContext({
            id: 'transcript-1',
            university: 'Example University',
            program: 'Urban Planning',
            dateUploaded: 42,
            semesters: [{
                term: 'Fall',
                year: 2026,
                courses: [
                    { code: 'PLAN 101', title: 'Urban Planning', grade: 'A', credits: 3 },
                    { code: 'GEOG 2340', title: 'Introduction to Geomatics', grade: '', credits: 3 },
                    { code: 'GEOG 1401', title: 'Weather and Climate', grade: 'W', credits: 3 },
                ],
            }],
        });

        const context = formatCandidateProfileContext({
            id: 'resume-1',
            name: 'Primary',
            blocks: [],
            candidateProfile: { signals: [], stories: [], education },
        }, 'GIS planning role');

        expect(context).toContain('Completed course: Urban Planning');
        expect(context).toContain('Upcoming coursework (not yet completed): Introduction to Geomatics');
        expect(context).not.toContain('Weather and Climate');
    });

    it('includes structured availability only for job-relevant context', () => {
        const profile = {
            id: 'resume-availability',
            name: 'Primary',
            blocks: [],
            candidateProfile: {
                signals: [],
                stories: [],
                availability: {
                    city: 'Toronto',
                    relocation: 'depends' as const,
                    workArrangements: ['hybrid' as const],
                    employmentTypes: ['full_time' as const],
                    startTiming: 'flexible' as const,
                    updatedAt: 42,
                },
            },
        };

        expect(formatCandidateProfileContext(profile, 'Toronto planning role')).toContain('Current city: Toronto');
        expect(formatCandidateProfileContext(profile)).not.toContain('APPROVED AVAILABILITY');
    });
});
