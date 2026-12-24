import { describe, it, expect, vi, beforeEach } from 'vitest';
import { analyzeJobFit, buildJobCandidateContext, cleanCoverLetterOutput, deriveCoverLetterSignals, finalizeCoverLetterOutput, finalizeGeneratedCoverLetter, formatParsedJobContext, getHardEligibilityRequirements } from './jobAiService';
import { callWithRetry, getModel } from './aiCore';
import { MAX_AI_POSTING_LENGTH } from './jobContext';
import { JOB_ANALYSIS_PROMPTS } from '../../prompts/index';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { CustomSkill, ResumeProfile } from '../../types';

// Heavy AI/external deps — isolate so we can test pure logic without network calls
vi.mock('./aiCore', () => ({
    getModel: vi.fn(),
    callWithRetry: vi.fn(),
    cleanJsonOutput: vi.fn((s: string) => s.trim()),
}));

vi.mock('../storage/bucketStorage', () => ({
    BucketStorage: { getBucket: vi.fn().mockResolvedValue(null) },
}));

vi.mock('../../prompts/index', () => ({
    JOB_ANALYSIS_PROMPTS: {
        JOB_FIT_ANALYSIS: {
            DEFAULT: vi.fn(() => 'mock-prompt'),
            PARSE: vi.fn(() => 'mock-parse-prompt'),
            SCORE: vi.fn(() => 'mock-score-prompt'),
        },
        TAILORED_SUMMARY: vi.fn(() => 'mock-summary-prompt'),
    },
    COVER_LETTER_PROMPTS: {
        COVER_LETTER: {
            STYLE_MODULES: { v1_direct: 'v1_direct' },
            GENERATE: vi.fn(() => 'mock-cl-prompt'),
        },
        CRITIQUE_COVER_LETTER: vi.fn(() => 'mock-critique-prompt'),
    },
}));

describe('cleanCoverLetterOutput', () => {
    it('strips markdown code block with json tag', () => {
        const input = '```json\n{"cover_letter": "Hello world"}\n```';
        expect(cleanCoverLetterOutput(input)).toBe('Hello world');
    });

    it('strips generic markdown code block', () => {
        const input = '```\nDear Hiring Manager,\n\nI am writing...\n```';
        expect(cleanCoverLetterOutput(input)).toBe('Dear Hiring Manager,\n\nI am writing...');
    });

    it('strips markdown code block with text tag', () => {
        const input = '```text\nSome letter content\n```';
        expect(cleanCoverLetterOutput(input)).toBe('Some letter content');
    });

    it('handles dangling opening backticks', () => {
        const input = '```json\nDear Manager,';
        expect(cleanCoverLetterOutput(input)).toBe('Dear Manager,');
    });

    it('handles dangling closing backticks', () => {
        const input = 'Dear Manager,\n```';
        expect(cleanCoverLetterOutput(input)).toBe('Dear Manager,');
    });

    it('returns plain text unchanged', () => {
        const input = 'Dear Hiring Manager,\n\nThank you for the opportunity.';
        expect(cleanCoverLetterOutput(input)).toBe(input);
    });

    it('extracts cover_letter key from JSON', () => {
        const input = '{"cover_letter": "My letter here."}';
        expect(cleanCoverLetterOutput(input)).toBe('My letter here.');
    });

    it('extracts text key from JSON', () => {
        const input = '{"text": "My text here."}';
        expect(cleanCoverLetterOutput(input)).toBe('My text here.');
    });

    it('extracts content key from JSON', () => {
        const input = '{"content": "My content here."}';
        expect(cleanCoverLetterOutput(input)).toBe('My content here.');
    });

    it('returns raw JSON if it has no known keys', () => {
        const input = '{"unknown_key": "value"}';
        expect(cleanCoverLetterOutput(input)).toBe(input);
    });

    it('trims surrounding whitespace', () => {
        const input = '  \n  Dear Manager,\n  \n  ';
        expect(cleanCoverLetterOutput(input)).toBe('Dear Manager,');
    });
});

describe('finalizeCoverLetterOutput', () => {
    it('removes model-created closings and appends the account name', () => {
        expect(finalizeCoverLetterOutput('Dear Hiring Manager,\n\nBody.\n\nSincerely,\n[Your Name]', 'Alex Morgan'))
            .toBe('Dear Hiring Manager,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('adds the exact account name when the model omits a closing', () => {
        expect(finalizeCoverLetterOutput('Dear Hiring Manager,\n\nBody.', 'Alex Morgan'))
            .toBe('Dear Hiring Manager,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('repairs a saved letter that has no salutation', () => {
        expect(finalizeCoverLetterOutput('Body.', 'Alex Morgan'))
            .toBe('Dear Hiring Manager,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('preserves an existing non-default salutation', () => {
        expect(finalizeCoverLetterOutput('Dear Ms. Chen,\n\nBody.', 'Alex Morgan'))
            .toBe('Dear Ms. Chen,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('uses a clearly named recipient when the parser found one', () => {
        expect(finalizeCoverLetterOutput('Body.', 'Alex Morgan', { recipientName: 'Jane Smith' }))
            .toBe('Dear Jane Smith,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('updates an older generic greeting when a named recipient is available', () => {
        expect(finalizeCoverLetterOutput('Dear Hiring Manager,\n\nBody.', 'Alex Morgan', { recipientName: 'Jane Smith' }))
            .toBe('Dear Jane Smith,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('uses a clearly stated hiring group when no person was named', () => {
        expect(finalizeCoverLetterOutput('Body.', 'Alex Morgan', { recipientTitle: 'Hiring Committee' }))
            .toBe('Dear Hiring Committee,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('keeps the generic greeting when recipient data is absent or uncertain', () => {
        expect(finalizeCoverLetterOutput('Body.', 'Alex Morgan', { recipientName: 'Hiring Team' }))
            .toBe('Dear Hiring Manager,\n\nBody.\n\nSincerely,\nAlex Morgan');
    });

    it('preserves legacy hiring-management salutations instead of duplicating them', () => {
        expect(finalizeCoverLetterOutput('To Hiring Management, City of Richmond Hill\n\nBody.', 'Alex Morgan'))
            .toBe('To Hiring Management, City of Richmond Hill\n\nBody.\n\nSincerely,\nAlex Morgan');
    });
});

describe('a letter the user has edited', () => {
    const letter = (ending: string) => `Dear Ms. Chen,\n\nI plan routes.\n\n${ending}`;
    const signed = letter('Sincerely,\nSam Lee');

    it.each([
        ['a P.S.', letter('Sincerely,\nSam Lee\n\nP.S. I start in May.\nCall any time.')],
        ['contact lines under the name', letter('Sincerely,\nSam Lee\nTransit Planner\n555-0100')],
        ['their own closing', letter('Kind regards,\nSam Lee')],
        ['a shorter signature', letter('Best,\nSammy')],
        ['a signature with a title', letter('Sincerely,\nSam Lee, MCIP')],
        ['their own signature on the same line', letter('Regards, Sam')],
        ['a title on the same line', letter('Sincerely, Sam Lee, MCIP')],
        ['a name still being typed', letter('Sincerely,\nSam Le')],
        ['a body line that starts like a closing', `Dear Ms. Chen,\n\nRegards for safety shaped my work.\nI plan routes.\n\nSincerely,\nSam Lee`],
    ])('keeps %s exactly', (_what, text) => expect(finalizeCoverLetterOutput(text, 'Sam Lee')).toBe(text));

    it.each([
        ['no closing', 'Dear Ms. Chen,\n\nI plan routes.', signed],
        ['a body line that starts like a closing, and no closing', 'Dear Ms. Chen,\n\nI plan routes.\nRegards for safety shaped my work.', 'Dear Ms. Chen,\n\nI plan routes.\nRegards for safety shaped my work.\n\nSincerely,\nSam Lee'],
        ['a P.S. and no closing', 'Dear Ms. Chen,\n\nI plan routes.\n\nP.S. I start in May.', letter('Sincerely,\nSam Lee\n\nP.S. I start in May.')],
        ['a paragraph about PS 118, and no closing', 'Dear Ms. Chen,\n\nI plan routes.\n\nPS 118 was my school.', 'Dear Ms. Chen,\n\nI plan routes.\n\nPS 118 was my school.\n\nSincerely,\nSam Lee'],
        ['a closing with no name', letter('Sincerely,'), signed],
        ['a P.S. with the name deleted', letter('Sincerely,\n\nP.S. I start in May.'), letter('Sincerely,\nSam Lee\n\nP.S. I start in May.')],
        ['a placeholder', letter('Sincerely,\n[Your Name]\n\nP.S. Hi'), letter('Sincerely,\nSam Lee\n\nP.S. Hi')],
        ['the name on the same line', letter('Sincerely, Sam Lee'), signed],
        ['a blank line before the name', letter('Sincerely,\n\nSam Lee'), signed],
        ['the name in other capitals', letter('Sincerely,\nsam lee'), signed],
        ['Windows line endings', letter('Sincerely,\nSam Lee\n\nP.S. Hi').replace(/\n/g, '\r\n'), letter('Sincerely,\nSam Lee\n\nP.S. Hi')],
        ['a closing word inside the P.S.', letter('Sincerely,\nSam Lee\n\nP.S. Give Jo my\nregards,\nand thanks.'), letter('Sincerely,\nSam Lee\n\nP.S. Give Jo my\nregards,\nand thanks.')],
        ['a code fence', letter('```\nroutes\n```\n\nSincerely,\nSam Lee'), letter('```\nroutes\n```\n\nSincerely,\nSam Lee')],
    ])('tidies %s once', (_what, text, expected) => {
        const once = finalizeCoverLetterOutput(text, 'Sam Lee');
        expect(once).toBe(expected);
        expect(finalizeCoverLetterOutput(once, 'Sam Lee')).toBe(expected);
    });

    it('removes nothing when the account has no name', () => {
        const text = letter('Regards,\nSam\n\nP.S. Hi');
        expect(finalizeCoverLetterOutput(text)).toBe(text);
    });

    it.each(['', ' \n\u00a0\n', 'Sincerely,\nSam Lee', 'Sincerely,\n[Your Name]'])('stores nothing for an emptied letter: %j', text =>
        expect(finalizeCoverLetterOutput(text, 'Sam Lee')).toBe(''));
});

describe('a letter the AI wrote', () => {
    it.each([
        ['Sincerely,\nJohn Doe\n555-0100', 'a wrong name and contact lines'],
        ['Best regards, John Doe', 'a wrong name on the same line'],
        ['Yours sincerely,\n\n[Your Name]\n[Your Phone]', 'placeholders'],
        ['Thank you,\nJohn', 'an informal closing'],
        ['', 'no closing'],
    ])('gets one sign-off with the account name: %j', ending => {
        const text = finalizeGeneratedCoverLetter(`Dear Ms. Chen,\n\nI plan routes.\n\n${ending}`, 'Sam Lee');
        expect(text).toBe('Dear Ms. Chen,\n\nI plan routes.\n\nSincerely,\nSam Lee');
        expect(finalizeCoverLetterOutput(text, 'Sam Lee')).toBe(text);
    });

    it('keeps a P.S. and a body line that starts like a closing', () => {
        const text = finalizeGeneratedCoverLetter('Dear Ms. Chen,\n\nRespectfully, I think routes matter.\n\nRegards,\nJohn Doe\n\nP.S. I start in May.', 'Sam Lee');
        expect(text).toBe('Dear Ms. Chen,\n\nRespectfully, I think routes matter.\n\nSincerely,\nSam Lee\n\nP.S. I start in May.');
    });

    it('signs above a P.S. when the AI left out the closing', () => {
        expect(finalizeGeneratedCoverLetter('I plan routes.\n\nPS: I start in May.', 'Sam Lee')).toBe('Dear Hiring Manager,\n\nI plan routes.\n\nSincerely,\nSam Lee\n\nPS: I start in May.');
    });

    it('has no sign-off until there is a name to sign with', () => {
        expect(finalizeGeneratedCoverLetter('Dear Ms. Chen,\n\nI plan routes.\n\nSincerely,\n[Your Name]')).toBe('Dear Ms. Chen,\n\nI plan routes.');
    });
});

describe('cover-letter candidate signals', () => {
    it('adds cautious first-role and current-education signals when supported', () => {
        const signals = deriveCoverLetterSignals({
            blocks: [{
                type: 'education',
                title: 'Bachelor of Planning',
                organization: 'University',
                dateRange: '2022 - Present',
                bullets: [],
                isVisible: true,
            }],
        } as any, { roleTitle: 'Planning Intern' } as any);

        expect(signals.some(signal => signal.includes('POSSIBLE FIRST-PROFESSIONAL-ROLE'))).toBe(true);
        expect(signals.some(signal => signal.includes('CURRENT-EDUCATION'))).toBe(true);
    });

    it('does not add a first-role signal when work history is present', () => {
        const signals = deriveCoverLetterSignals({
            blocks: Array.from({ length: 5 }, (_, index) => ({
                type: 'work',
                title: `Role ${index + 1}`,
                organization: 'Company',
                dateRange: '2018 - 2025',
                bullets: ['Delivered measurable results.'],
                isVisible: true,
            })),
        } as any, { roleTitle: 'Project Manager' } as any);

        expect(signals.some(signal => signal.includes('POSSIBLE FIRST-PROFESSIONAL-ROLE'))).toBe(false);
    });
});

describe('hard eligibility requirements', () => {
    it('extracts explicit gates without inferring whether the user meets them', () => {
        expect(getHardEligibilityRequirements({
            companyName: 'Example',
            roleTitle: 'Planner',
            applicationDeadline: null,
            keySkills: [],
            coreResponsibilities: [],
            requirements: [
                { text: 'Canadian citizenship', category: 'hard_gate', priority: 'hard_gate' },
                { text: 'Active PMP certification', category: 'hard_gate', priority: 'hard_gate' },
                { text: 'Microsoft Excel', category: 'skill', priority: 'required' },
            ],
        })).toEqual(['Canadian citizenship', 'Active PMP certification']);
    });

    it('keeps legacy hard-gate arrays visible for older saved analyses', () => {
        expect(getHardEligibilityRequirements({
            companyName: 'Example',
            roleTitle: 'Planner',
            applicationDeadline: null,
            keySkills: [],
            coreResponsibilities: [],
            hardGates: ['Must reside in Yukon'],
        })).toEqual(['Must reside in Yukon']);
    });
});

describe('job context assembly', () => {
    const resume = {
        id: 'resume-1',
        name: 'Primary Resume',
        blocks: [{
            id: 'work-1',
            type: 'work',
            title: 'Planning Assistant',
            organization: 'City of Toronto',
            dateRange: '2022 - Present',
            bullets: ['Used ArcGIS to support transportation planning projects.'],
            isVisible: true,
        }],
    } as any;

    const parsedJob = {
        roleTitle: 'Student Transportation Planner',
        companyName: 'Transit Co.',
        keySkills: ['ArcGIS', 'Data analysis'],
        requiredSkills: [],
        coreResponsibilities: ['Analyze transportation data'],
        coverLetterHooks: ['Transit Co. is modernizing regional mobility through data-informed planning.'],
        applicationDeadline: null,
        courseworkRequirements: ['Statistics'],
        educationRequirements: [],
        experienceRequirements: [],
        hardGates: [],
        preferredRequirements: [],
    } as any;

    const transcript = {
        id: 'transcript-1',
        program: 'Urban Planning',
        university: 'University of Waterloo',
        semesters: [{
            term: 'Fall 2024',
            year: 2024,
            courses: [
                { code: 'PLAN 302', title: 'Statistics for Planning', grade: '86', credits: 0.5 },
                { code: 'HIST 101', title: 'Canadian History', grade: '90', credits: 0.5 },
            ],
        }],
        dateUploaded: Date.now(),
    } as any;

    const skill = (name: string) => ({
        id: name,
        user_id: 'user-1',
        name,
        proficiency: 'comfortable',
        created_at: '',
        updated_at: '',
    } as any);

    it('includes only job-relevant skills and academic evidence', () => {
        const context = buildJobCandidateContext(
            [resume],
            [skill('ArcGIS'), skill('Baking')],
            transcript,
            parsedJob,
        );

        expect(context.prompt).toContain('ArcGIS');
        expect(context.prompt).not.toContain('Baking');
        expect(context.prompt).toContain('Statistics for Planning');
        expect(context.prompt).not.toContain('Canadian History');
        expect(context.academicEvidence).toEqual([
            'Statistics for Planning (PLAN 302) — 86',
            'Urban Planning at University of Waterloo',
        ]);
    });

    it('labels upcoming coursework and omits withdrawn courses', () => {
        const context = buildJobCandidateContext(
            [resume],
            [],
            {
                ...transcript,
                semesters: [{
                    term: 'Fall 2026',
                    year: 2026,
                    courses: [
                        { code: 'GEOG 2340', title: 'Introduction to Geomatics', grade: '', credits: 0.5 },
                        { code: 'GEOG 1401', title: 'Weather and Climate', grade: 'W', credits: 0.5 },
                    ],
                }],
            },
            { ...parsedJob, courseworkRequirements: ['GIS'] },
        );

        expect(context.academicEvidence).toContain('Upcoming coursework (not yet completed): Introduction to Geomatics (GEOG 2340)');
        expect(context.academicEvidence.join('\n')).not.toContain('Weather and Climate');
    });

    it('omits transcripts when the parsed job has no education or coursework need', () => {
        const context = buildJobCandidateContext(
            [resume],
            [],
            transcript,
            { ...parsedJob, roleTitle: 'Project Manager', courseworkRequirements: [] },
        );

        expect(context.prompt).not.toContain('ACADEMIC EVIDENCE');
        expect(context.academicEvidence).toEqual([]);
    });

    it('uses a matching resume education block before adding transcript program evidence', () => {
        const context = buildJobCandidateContext(
            [{
                ...resume,
                blocks: [{
                    id: 'education-1',
                    type: 'education',
                    title: 'Bachelor of Urban Planning',
                    organization: 'University of Waterloo',
                    dateRange: '2021 - 2025',
                    bullets: [],
                    isVisible: true,
                }],
            } as any],
            [],
            transcript,
            { ...parsedJob, courseworkRequirements: [], educationRequirements: ['Urban Planning degree'] },
        );

        expect(context.prompt).toContain('Bachelor of Urban Planning');
        expect(context.prompt).not.toContain('ACADEMIC EVIDENCE');
        expect(context.academicEvidence).toEqual([]);
    });

    it('formats downstream context from parsed job data without the raw posting', () => {
        const context = formatParsedJobContext(parsedJob, ['Statistics for Planning (PLAN 302) — 86']);

        expect(context).toContain('Role: Student Transportation Planner at Transit Co.');
        expect(context).toContain('[required] coursework: Statistics');
        expect(context).toContain('Transit Co. is modernizing regional mobility');
        expect(context).toContain('Statistics for Planning (PLAN 302) — 86');
        expect(context).not.toContain('RAW JOB DESCRIPTION');
    });

    it('keeps preferred requirements visibly separate from mandatory requirements', () => {
        const context = formatParsedJobContext({
            ...parsedJob,
            requirements: [
                { text: 'Bachelor degree', category: 'education', priority: 'required' },
                { text: 'Master degree', category: 'education', priority: 'preferred' },
                { text: 'Professional licence', category: 'hard_gate', priority: 'hard_gate' },
            ],
            educationRequirements: [],
            hardGates: [],
            preferredRequirements: [],
        });

        expect(context).toContain('[required] education: Bachelor degree');
        expect(context).toContain('[preferred] education: Master degree');
        expect(context).toContain('[hard_gate] hard_gate: Professional licence');
    });
});

describe('parse and score call boundaries', () => {
    beforeEach(() => {
        vi.mocked(callWithRetry).mockImplementation(async (fn: any) => fn({}));
        vi.mocked(getModel).mockImplementation(async (params: any) => ({
            generateContent: vi.fn().mockResolvedValue({
                        response: {
                    usageMetadata: {},
                    text: () => params.task === 'extraction'
                        ? JSON.stringify({
                            roleTitle: 'Planner',
                            companyName: 'Transit Co.',
                            location: null,
                            keySkills: ['ArcGIS'],
                            requiredSkills: [],
                            coreResponsibilities: ['Plan projects'],
                            applicationDeadline: null,
                            coverLetterHooks: ['Transit Co. is modernizing regional mobility.'],
                            requirements: [
                                { text: 'ArcGIS', category: 'skill', priority: 'required' },
                                { text: 'Statistics', category: 'coursework', priority: 'preferred' },
                            ],
                            educationRequirements: [],
                            courseworkRequirements: [],
                            experienceRequirements: [],
                            hardGates: [],
                            preferredRequirements: [],
                        })
                        : JSON.stringify({
                            compatibilityScore: 72,
                            reasoning: 'Strong evidence match.',
                            strengths: ['ArcGIS'],
                            weaknesses: [],
                            recommendedBlockIds: ['work-1'],
                        }),
                },
            }),
        } as any));
    });

    it('parses the raw posting first and scores using parsed data instead of raw text', async () => {
        const parsePrompt = vi.mocked(JOB_ANALYSIS_PROMPTS.JOB_FIT_ANALYSIS.PARSE);
        const scorePrompt = vi.mocked(JOB_ANALYSIS_PROMPTS.JOB_FIT_ANALYSIS.SCORE);
        const rawJob = 'RAW JOB DESCRIPTION THAT MUST NOT REACH THE SCORE PROMPT';
        parsePrompt.mockImplementation((text: string) => `PARSE:${text}`);
        scorePrompt.mockImplementation((parsed: string, candidate: string) => `SCORE:${parsed}\n${candidate}`);

        const result = await analyzeJobFit(rawJob, [{
            id: 'resume-1',
            name: 'Primary Resume',
            blocks: [{
                id: 'work-1',
                type: 'work',
                title: 'Planner',
                organization: 'Transit Co.',
                dateRange: '2022 - Present',
                bullets: ['Used ArcGIS.'],
                isVisible: true,
            }],
        } as any]);

        expect(parsePrompt).toHaveBeenCalledWith(rawJob);
        expect(scorePrompt).toHaveBeenCalledOnce();
        expect(scorePrompt.mock.calls[0][0]).toContain('"roleTitle": "Planner"');
        expect(scorePrompt.mock.calls[0][0]).toContain('"priority": "required"');
        expect(scorePrompt.mock.calls[0][1]).not.toContain(rawJob);
        expect(result.compatibilityScore).toBe(72);
        expect(result.distilledJob.roleTitle).toBe('Planner');
        expect(result.distilledJob.coverLetterHooks).toEqual(['Transit Co. is modernizing regional mobility.']);
        expect(result.distilledJob.requirements).toEqual([
            { text: 'ArcGIS', category: 'skill', priority: 'required' },
            { text: 'Statistics', category: 'coursework', priority: 'preferred' },
        ]);
    });

    describe('with a reply that is missing or has malformed fields', () => {
        const parsed = { roleTitle: 'Planner', companyName: 'Transit Co.', keySkills: ['ArcGIS'], coreResponsibilities: ['Plan projects'] };
        const resume = { id: 'resume-1', name: 'Primary', blocks: [{ id: 'work-1', type: 'work', title: 'Planner', organization: 'Transit Co.', dateRange: '2022', bullets: ['Used ArcGIS.'], isVisible: true }] } as ResumeProfile;
        const score = (scoring: unknown, extraction: unknown = parsed) => {
            vi.mocked(getModel).mockImplementation(async params => ({
                generateContent: async () => ({ response: { text: () => JSON.stringify(params?.task === 'extraction' ? extraction : scoring) } }),
            }) as unknown as Awaited<ReturnType<typeof getModel>>);
            return analyzeJobFit('Posting', [resume]);
        };

        it('turns text into a list, and a written score into a number', async () => {
            expect(await score({ compatibilityScore: '85%', strengths: 'SQL', weaknesses: null })).toMatchObject({
                compatibilityScore: 85, strengths: ['SQL'], weaknesses: [], bestResumeProfileId: 'resume-1',
            });
        });

        it('keeps a score of zero', async () => {
            expect((await score({ compatibilityScore: 0 })).compatibilityScore).toBe(0);
        });

        it.each([{}, null, [[]], { compatibilityScore: 'high' }, { strengths: ['SQL'] }])('refuses a score reply of %j', async reply => {
            await expect(score(reply)).rejects.toThrow(ERROR_MESSAGES.UNKNOWN_ERROR);
        });

        it('refuses a posting reply with nothing in it', async () => {
            await expect(score({ compatibilityScore: 72 }, {})).rejects.toThrow('NOT_A_JOB');
        });
    });

    it('finds an AI ban at the end of a posting too long to send whole', async () => {
        const posting = `${'Plan bus routes for the region.\n'.repeat(500)}Do not use AI to write your application.`;
        const resume = { id: 'primary', name: 'Primary', blocks: [{ id: 'work-1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: ['Used ArcGIS.'], isVisible: true }] } as ResumeProfile;

        const result = await analyzeJobFit(posting, [resume]);

        expect(result.distilledJob).toMatchObject({ isAiBanned: true, aiBanReason: 'Do not use AI to write your application.' });
        expect(result.cleanedDescription).toHaveLength(MAX_AI_POSTING_LENGTH);
    });

    it.each([
        ['an account with no resume', []],
        ['a resume with nothing shown', [{ id: 'work-1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: [], isVisible: false }]],
    ])('asks for a resume without using the AI for %s', async (_name, blocks) => {
        vi.mocked(getModel).mockClear();
        const skill = { id: 's', user_id: 'u', name: 'ArcGIS', proficiency: 'expert', created_at: '', updated_at: '' } as CustomSkill;

        const result = await analyzeJobFit('Plan bus routes.\nDo not use AI to apply.', [{ id: 'primary', name: 'Primary Experience', blocks } as ResumeProfile], [skill]);

        expect(getModel).not.toHaveBeenCalled();
        expect(result.reasoning).toContain('Resume required');
        expect(result.compatibilityScore).toBeUndefined();
        expect(result.cleanedDescription).toBe('Plan bus routes.\nDo not use AI to apply.');
        expect(result.distilledJob).toMatchObject({ keySkills: [], coreResponsibilities: [], isAiBanned: true });
    });
});
