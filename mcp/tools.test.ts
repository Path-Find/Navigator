import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfFileName, resolveOutputFolder } from './pdfFiles';
import type { RenderPdfs } from './renderPdf';
import { getGradePoint } from '../src/modules/grad/utils/gpaUtils';
import { createTools, type LoadApplications, type Query } from './tools';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const POSTING = 'Transit Planner\nPlan bus routes with GIS.\nMust hold a valid G licence.\nYou will write reports for council.';

let db: PGlite;
/** Runs before the next write of a score, as something saved from another window would. */
let beforeScore: (() => Promise<unknown>) | null = null;
/** The same, between reading a job and reading anything asked for alongside it. */
let beforeJobRead: (() => Promise<unknown>) | null = null;
const query: Query = async (text, params) => {
    const meanwhile = text.includes('SET analysis =') && text.includes('fit_score') ? beforeScore : null;
    if (meanwhile) {
        beforeScore = null;
        await meanwhile();
    }
    if (beforeJobRead && text.startsWith('SELECT * FROM jobs WHERE id')) await beforeJobRead();
    return (await db.query<Record<string, unknown>>(text, params as unknown[])).rows;
};
// Stands in for Chrome; renderPdf.test.ts covers the real one.
const renderPdfs = vi.fn<RenderPdfs>();
const tools = createTools(query, renderPdfs);

// Same path the server takes: validate the input, then run.
const call = async (name: keyof typeof tools, input: unknown = {}) => {
    const tool = tools[name];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return await (tool.run as (value: unknown) => Promise<any>)(tool.input.parse(input));
};

const resume = {
    id: 'primary', name: 'Resume',
    blocks: [
        { id: 'sum', type: 'summary', title: 'Summary', organization: '', dateRange: '', bullets: ['Planner'], isVisible: true },
        { id: 'work-1', type: 'work', title: 'Planning Assistant', organization: 'City', dateRange: '2024', bullets: ['Mapped bus routes with GIS'], isVisible: true },
        { id: 'work-2', type: 'work', title: 'Barista', organization: 'Cafe', dateRange: '2020', bullets: ['Served coffee'], isVisible: true },
    ],
};
const parsed = {
    roleTitle: 'Transit Planner', companyName: 'Metro', canonicalTitle: 'Transit Planner',
    recipientName: 'Dana Smith', keySkills: ['GIS'], coreResponsibilities: ['Plan bus routes'],
    requirements: [{ text: 'Valid G licence', category: 'hard_gate', priority: 'hard_gate' }],
};
const result = {
    compatibilityScore: 72, reasoning: 'You have direct mapping experience.', strengths: ['GIS'], weaknesses: ['Council reports'],
    resumeTailoringInstructions: ['Lead with GIS'], coverLetterTailoringInstructions: ['Lead with routes'],
    recommendedBlockIds: ['work-1', 'made-up'],
};
const save = async (extra = {}) => (await call('save_job', { position: 'Transit Planner', company: 'Metro', posting: POSTING, ...extra }));

beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('The MCP tools must not make network calls'); }));
    db = new PGlite();
    await db.exec(`
        CREATE SCHEMA neon_auth;
        CREATE TABLE neon_auth."user" (id uuid PRIMARY KEY, email text);
        CREATE TABLE profiles (id uuid PRIMARY KEY, full_name text, cover_letter_preferences text, journey text, is_admin boolean DEFAULT false);
        CREATE TABLE resumes (user_id uuid, profile_id text, content jsonb, UNIQUE (user_id, profile_id));
        CREATE TABLE user_skills (user_id uuid, name text, proficiency text, evidence text, updated_at timestamptz DEFAULT now(), UNIQUE (user_id, name));
        CREATE TABLE transcripts (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES profiles(id) DEFERRABLE INITIALLY DEFERRED,
            university text, program text, content jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE jobs (
            id uuid PRIMARY KEY, user_id uuid NOT NULL, job_title text, company text, location text, description text, url text,
            analysis jsonb, status text DEFAULT 'saved' CHECK (status IN ('new','saved','applied','interview','offer','rejected','ghosted','feed','error','analyzing')),
            fit_score integer, resume_id text, cover_letter text, cover_letter_critique jsonb, date_added timestamptz NOT NULL DEFAULT now(),
            source_type text, canonical_role text, original_text text, updated_at timestamptz DEFAULT now(),
            FOREIGN KEY (user_id, resume_id) REFERENCES resumes (user_id, profile_id));
    `);
});
afterAll(async () => { await db.close(); vi.unstubAllGlobals(); });
beforeEach(async () => {
    await db.exec('DELETE FROM jobs; DELETE FROM resumes; DELETE FROM user_skills; DELETE FROM transcripts; DELETE FROM profiles;');
    await query('INSERT INTO profiles (id, full_name, is_admin) VALUES ($1, $2, true), ($3, $4, false)', [ME, 'Sam Lee', OTHER, 'Someone Else']);
    await query('INSERT INTO resumes VALUES ($1, $2, $3)', [ME, 'primary', JSON.stringify(resume)]);
    await query('INSERT INTO user_skills VALUES ($1, $2, $3, NULL)', [ME, 'GIS', 'expert']);
});

it('saves contact details without touching the rest of the resume', async () => {
    await call('save_contact_details', { phone: '555-0100', website: 'example.com' });
    expect((await call('save_contact_details', { website: '' })).contact).toEqual({ phone: '555-0100', website: '' });
    const { resumes } = await call('get_profile');
    expect(resumes[0]).toEqual({ ...resume, contact: { phone: '555-0100', website: '' } });
    await expect(call('save_contact_details', {})).rejects.toThrow('at least one');
    await expect(call('save_contact_details', { email: 'nope' })).rejects.toThrow();
});

describe('form answers', () => {
    const licence = { question: 'Do you hold a QUESTIONMARKER licence?', answer: 'ANSWERMARKER', note: 'NOTEMARKER only; ask for other employers' };
    const answers = async () => (await call('get_form_answers')).answers;

    it('saves, corrects and forgets them without touching the rest of the resume', async () => {
        expect(await answers()).toEqual([]);
        const { saved: [first, second] } = await call('save_form_answers', { answers: [licence, { question: 'Notice period?', answer: 'Two weeks' }] });
        expect(await answers()).toEqual([{ id: first.id, ...licence }, { id: second.id, question: 'Notice period?', answer: 'Two weeks' }]);

        // Leaving the note out keeps it, so an answer never quietly loses its limits.
        await call('save_form_answers', { answers: [{ id: first.id, question: 'Licence?', answer: 'Class G' }] });
        expect((await answers())[0]).toEqual({ id: first.id, question: 'Licence?', answer: 'Class G', note: licence.note });
        await call('save_form_answers', { answers: [{ id: first.id, question: 'Licence?', answer: 'Class G', note: '' }] });
        expect((await answers())[0]).toEqual({ id: first.id, question: 'Licence?', answer: 'Class G' });

        await call('forget', { id: first.id });
        expect(await answers()).toMatchObject([{ id: second.id }]);
        expect((await call('get_profile')).resumes[0]).toEqual(resume);
    });

    it('refuses unknown and repeated IDs without saving the rest', async () => {
        const { saved: [{ id }] } = await call('save_form_answers', { answers: [licence] });
        const other = { question: 'New?', answer: 'Yes' };
        await expect(call('save_form_answers', { answers: [other, { ...other, id: 'made-up' }] })).rejects.toThrow('No form answer');
        await expect(call('save_form_answers', { answers: [{ ...other, id }, { ...other, id }] })).rejects.toThrow('listed twice');
        expect(await answers()).toEqual([{ id, ...licence }]);
    });

    it('never puts one in the profile or a prompt', async () => {
        await call('save_form_answers', { answers: [licence] });
        const { job } = await save();
        const outputs = [await call('prepare_scoring', { id: job.id })];
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        for (const name of ['get_job', 'prepare_application', 'prepare_resume', 'prepare_cover_letter'] as const) outputs.push(await call(name, { id: job.id }));
        outputs.push(await call('get_profile'), await call('start_interview'), await call('start_interview', { jobId: job.id }));
        for (const output of outputs) expect(JSON.stringify(output)).not.toMatch(/MARKER|formAnswers/);
        expect(JSON.stringify(await answers())).toContain('ANSWERMARKER');
    });

    it("needs a resume, and leaves other people's alone", async () => {
        const theirs = { ...resume, formAnswers: [{ id: 'theirs', question: 'Q', answer: 'A' }] };
        await query('INSERT INTO resumes VALUES ($1, $2, $3)', [OTHER, 'primary', JSON.stringify(theirs)]);
        await call('save_form_answers', { answers: [licence] });
        expect(await answers()).toHaveLength(1);
        await expect(call('forget', { id: 'theirs' })).rejects.toThrow('No remembered');
        await expect(call('save_form_answers', { answers: [{ ...licence, id: 'theirs' }] })).rejects.toThrow('No form answer');
        expect((await query('SELECT content FROM resumes WHERE user_id = $1', [OTHER]))[0].content).toEqual(theirs);
        await query('DELETE FROM resumes WHERE user_id = $1', [ME]);
        expect(await answers()).toEqual([]);
        await expect(call('save_form_answers', { answers: [licence] })).rejects.toThrow('no resume yet');
    });
});

describe('skills', () => {
    const list = async () => (await call('get_profile')).skills;
    const add = (name: string, evidence: string | null = null, user = ME) =>
        query('INSERT INTO user_skills VALUES ($1, $2, $3, $4)', [user, name, 'learning', evidence]);

    it('adds them and corrects one field without losing the other', async () => {
        const { saved } = await call('save_skills', { skills: [{ name: 'ms excel', proficiency: 'comfortable', evidence: 'Built budget sheets' }] });
        expect(saved).toEqual([{ name: 'Microsoft Excel', proficiency: 'comfortable', evidence: 'Built budget sheets' }]);
        expect((await call('save_skills', { skills: [{ name: 'Excel', proficiency: 'expert' }] })).saved)
            .toEqual([{ name: 'Microsoft Excel', proficiency: 'expert', evidence: 'Built budget sheets' }]);
        expect((await call('save_skills', { skills: [{ name: 'Microsoft Excel', evidence: 'Ran the payroll sheet' }] })).saved)
            .toEqual([{ name: 'Microsoft Excel', proficiency: 'expert', evidence: 'Ran the payroll sheet' }]);
        expect((await call('save_skills', { skills: [{ name: 'Microsoft Excel', evidence: '' }] })).saved[0].evidence).toBeNull();
        expect(await list()).toHaveLength(2);
    });

    it('corrects, renames and removes names that are not stored the canonical way', async () => {
        await add('excel', 'Sheets');
        await add('MS Word ');
        expect((await call('save_skills', { skills: [{ name: 'Microsoft Excel', proficiency: 'expert' }] })).saved)
            .toEqual([{ name: 'excel', proficiency: 'expert', evidence: 'Sheets' }]);
        await call('save_skills', { skills: [{ name: 'excel', newName: 'ms excel' }], remove: ['Microsoft Word'] });
        expect((await list()).map((skill: { name: string }) => skill.name).sort()).toEqual(['GIS', 'Microsoft Excel']);
        expect((await list()).find((skill: { name: string }) => skill.name === 'Microsoft Excel').evidence).toBe('Sheets');
        await call('save_skills', { skills: [{ name: 'gis', newName: 'Gis' }] });
        expect((await list()).map((skill: { name: string }) => skill.name).sort()).toEqual(['Gis', 'Microsoft Excel']);
    });

    it('clears up two spellings of one skill', async () => {
        await add('excel', 'Sheets');
        await add('Microsoft Excel');
        await expect(call('save_skills', { remove: ['Ms Excel'] })).rejects.toThrow('could be any of');
        await expect(call('save_skills', { skills: [{ name: 'excel', newName: 'Microsoft Excel' }] })).rejects.toThrow('already saved');
        await call('save_skills', { skills: [{ name: 'excel', newName: 'Microsoft Excel' }], remove: ['Microsoft Excel'] });
        expect(await list()).toContainEqual({ name: 'Microsoft Excel', proficiency: 'learning', evidence: 'Sheets' });
        expect(await list()).toHaveLength(2);
    });

    it('saves nothing when any change is wrong', async () => {
        await add('SQL', 'Queries');
        await add('Tableau');
        const before = await list();
        const fine = { name: 'Python', proficiency: 'learning' };
        for (const [bad, message] of [
            [{ name: 'SQL', newName: 'tableau' }, 'already saved'],
            [{ name: 'gis', proficiency: 'expert' }, 'listed twice'],
            [{ name: 'Forklift' }, 'needs a proficiency'],
            [{ name: 'Forklift', newName: 'Crane' }, 'to rename'],
            [{ name: 'SQL' }, 'Nothing to change'],
            [{ name: 'python', proficiency: 'expert' }, 'listed twice'],
        ] as const) {
            await expect(call('save_skills', { skills: [fine, bad], remove: ['GIS'] })).rejects.toThrow(message);
        }
        await expect(call('save_skills', { skills: [fine], remove: ['Forklift'] })).rejects.toThrow('to remove');
        await expect(call('save_skills', {})).rejects.toThrow('at least one');
        await expect(call('save_skills', { skills: [{ name: 'Go', proficiency: 'beginner' }] })).rejects.toThrow();
        expect(await list()).toEqual(before);
    });

    it('rolls back every change when the database refuses one, and when a skill vanishes meanwhile', async () => {
        await add('SQL');
        const before = await list();
        const changes = { skills: [{ name: 'SQL', proficiency: 'expert' }, { name: 'Python', proficiency: 'learning' }], remove: ['GIS'] };
        const failing = (sabotage: () => Promise<unknown>) => createTools(async (text, params) => {
            if (text.startsWith('WITH ready')) await sabotage();
            return query(text, params);
        }, renderPdfs).save_skills;
        await expect(failing(() => add('Python')).run(changes)).rejects.toThrow('unique');
        expect((await list()).filter((skill: { name: string }) => skill.name !== 'Python')).toEqual(before);
        await query("DELETE FROM user_skills WHERE name IN ('SQL', 'Python')");
        await add('SQL');
        await expect(failing(() => query("DELETE FROM user_skills WHERE name = 'SQL'")).run(changes)).rejects.toThrow('changed meanwhile');
        expect((await list()).map((skill: { name: string }) => skill.name)).toEqual(['GIS']);
    });

    it("leaves other people's alone", async () => {
        await add('SQL', 'Theirs', OTHER);
        await expect(call('save_skills', { remove: ['SQL'] })).rejects.toThrow('No saved skill');
        await call('save_skills', { skills: [{ name: 'SQL', proficiency: 'expert' }] });
        await call('save_skills', { remove: ['SQL'] });
        expect(await query('SELECT name, proficiency, evidence FROM user_skills WHERE user_id = $1', [OTHER]))
            .toEqual([{ name: 'SQL', proficiency: 'learning', evidence: 'Theirs' }]);
    });
});

describe('asking about gaps', () => {
    const gate = 'Valid G licence';
    const skill = 'Microsoft Access';
    const asking = {
        ...parsed,
        requirements: [
            ...parsed.requirements,
            { text: skill, category: 'skill', priority: 'required' },
            { text: 'French', category: 'skill', priority: 'preferred' },
        ],
    };
    const gateQuestion = { requirement: gate, question: 'Do you hold a G licence?' };
    const skillQuestion = { requirement: skill, question: 'Have you used Microsoft Access?' };
    const score = (id: string, questions: object[], job: object = asking) => call('save_score', { id, job, result, questions });
    const scored = async (questions: object[] = [gateQuestion, skillQuestion]) => {
        const { job } = await save();
        return { id: job.id as string, saved: await score(job.id, questions) };
    };
    const answer = async (id: string, requirement: string, words = 'Yes') =>
        (await call('save_form_answers', { jobId: id, answers: [{ question: `About ${requirement}?`, answer: words, settles: [requirement] }] }));
    const briefs = async (id: string): Promise<string[]> => [await call('prepare_resume', { id }), await call('prepare_cover_letter', { id })];
    const stored = async () => (await query('SELECT analysis, content FROM jobs, resumes ORDER BY jobs.id, resumes.user_id'));

    it('returns the open ones after scoring, and puts them first before writing', async () => {
        const { job } = await save();
        expect(await call('prepare_scoring', { id: job.id })).toContain('get_form_answers');
        const saved = await score(job.id, [gateQuestion, skillQuestion]);
        expect(saved.openQuestions).toEqual([gateQuestion, skillQuestion]);
        expect(saved.next).toContain('before prepare_resume or prepare_cover_letter');
        expect(saved.next).toContain('in one numbered list, in one message');
        expect(saved.next).toMatch(new RegExp(`call prepare_application with id ${job.id}.*Then ask the user`));
        for (const brief of await briefs(job.id)) {
            expect(brief).toMatch(/^ASK FIRST/);
            expect(brief).toContain('all in one numbered list, in one message');
            expect(brief).toContain(`2. ${skillQuestion.question}`);
            expect(brief).not.toContain('save what they confirm with save_stories');
        }
    });

    it('never drops a hard gate that was left out', async () => {
        const { saved } = await scored([skillQuestion]);
        expect(saved.openQuestions).toEqual([skillQuestion, { requirement: gate, question: `Do you meet this requirement: ${gate}?` }]);
    });

    it('refuses preferred, unknown and repeated requirements, and unknown answers', async () => {
        const { job } = await save();
        await expect(score(job.id, [{ requirement: 'French', question: 'French?' }])).rejects.toThrow('Not a required');
        await expect(score(job.id, [{ requirement: 'Forklift', question: 'Forklift?' }])).rejects.toThrow('Not a required');
        await expect(score(job.id, [skillQuestion, skillQuestion])).rejects.toThrow('listed twice');
        await expect(score(job.id, [{ ...skillQuestion, answerId: 'made-up' }])).rejects.toThrow('No form answer');
        expect((await call('get_job', { id: job.id })).score).toBeNull();
    });

    it('accepts a required skill that is only in requiredSkills', async () => {
        const { job } = await save();
        const saved = await score(job.id, [{ requirement: 'Excel', question: 'Excel?' }], { ...parsed, requirements: [], requiredSkills: [{ name: 'Excel', level: 'comfortable' }] });
        expect(saved.openQuestions).toHaveLength(1);
    });

    it('does not ask what a saved answer already settles, and shows only that answer', async () => {
        const { saved: [licence] } = await call('save_form_answers', { answers: [
            { question: 'Licence?', answer: 'SETTLEDMARKER', note: 'Any employer' },
            { question: 'Unrelated?', answer: 'UNLINKEDMARKER' },
        ] });
        const { id, saved } = await scored([{ ...gateQuestion, answerId: licence.id }, skillQuestion]);
        expect(saved.openQuestions).toEqual([skillQuestion]);
        for (const brief of await briefs(id)) {
            expect(brief).not.toContain(gateQuestion.question);
            expect(brief).toContain('Answer: SETTLEDMARKER');
            expect(brief).toContain('Applies: Any employer');
            expect(brief).not.toContain('UNLINKEDMARKER');
        }
        expect(JSON.stringify(await call('get_job', { id }))).not.toContain('SETTLEDMARKER');
    });

    it('closes a question when it is answered, including with no', async () => {
        const { id } = await scored();
        expect((await answer(id, gate)).openQuestions).toEqual([skillQuestion]);
        expect((await answer(id, ' microsoft access ', 'No')).openQuestions).toEqual([]);
        for (const brief of await briefs(id)) {
            expect(brief).not.toContain('ASK FIRST:');
            expect(brief).toContain(`Requirement: ${skill}\n`);
            expect(brief).toContain('Answer: No');
            expect(brief).toContain('never claim what they answered "no" to');
        }
    });

    it('reopens a question when its answer is forgotten', async () => {
        const { id } = await scored([gateQuestion]);
        const { saved: [{ id: answerId }] } = await answer(id, gate, 'FORGOTMARKER');
        await call('forget', { id: answerId });
        for (const brief of await briefs(id)) {
            expect(brief).toMatch(/^ASK FIRST/);
            expect(brief).not.toContain('FORGOTMARKER');
        }
    });

    it('keeps answers through a rescore, even when the requirement is left out or reworded', async () => {
        const { id } = await scored();
        const { saved: [licence] } = await answer(id, gate);
        await answer(id, skill, 'No');
        expect(await call('prepare_scoring', { id })).toContain(`- ${gate} [answerId ${licence.id}]`);
        expect((await score(id, [gateQuestion, skillQuestion])).openQuestions).toEqual([]);
        expect((await score(id, [])).openQuestions).toEqual([]);

        const reworded = { ...asking, requirements: [{ text: 'G class licence', category: 'hard_gate', priority: 'hard_gate' }] };
        const again = await score(id, [{ requirement: 'G class licence', question: 'G class?', answerId: licence.id }], reworded);
        expect(again.openQuestions).toEqual([]);
        const { questions } = (await call('get_job', { id })).analysis;
        expect(questions.map((item: { requirement: string }) => item.requirement)).toEqual(['G class licence', skill]);
    });

    it('keeps both requirements that one answer settled', async () => {
        const { id } = await scored();
        const { saved: [{ id: answerId }] } = await call('save_form_answers', { jobId: id, answers: [{ question: 'Both?', answer: 'Yes', settles: [gate, skill] }] });
        expect((await score(id, [{ ...gateQuestion, answerId }])).openQuestions).toEqual([]);
        expect((await call('get_job', { id })).analysis.questions).toMatchObject([{ requirement: gate, answerId }, { requirement: skill, answerId }]);
    });

    it('saves nothing when the job or question is wrong, or the job is not theirs', async () => {
        const { id } = await scored();
        await query('INSERT INTO resumes VALUES ($1, $2, $3)', [OTHER, 'primary', JSON.stringify(resume)]);
        const theirs = '33333333-3333-4333-8333-333333333333';
        await query("INSERT INTO jobs (id, user_id, analysis) VALUES ($1, $2, $3)", [theirs, OTHER, JSON.stringify({ questions: [gateQuestion] })]);
        const before = await stored();
        const licence = { question: 'Licence?', answer: 'Yes', settles: [gate] };
        await expect(call('save_form_answers', { jobId: theirs, answers: [licence] })).rejects.toThrow('No job with that ID');
        await expect(call('save_form_answers', { jobId: '44444444-4444-4444-8444-444444444444', answers: [licence] })).rejects.toThrow('No job with that ID');
        await expect(call('save_form_answers', { jobId: id, answers: [licence, { ...licence, settles: ['Forklift'] }] })).rejects.toThrow('no question for');
        await expect(call('save_form_answers', { jobId: id, answers: [licence, licence] })).rejects.toThrow('same requirement');
        await expect(call('save_form_answers', { jobId: id, answers: [{ question: 'Q', answer: 'A' }] })).rejects.toThrow('Pass `settles`');
        await expect(call('save_form_answers', { answers: [licence] })).rejects.toThrow('Pass jobId');
        expect(await stored()).toEqual(before);
    });

    it('asks nothing when there are no gaps', async () => {
        const { job } = await save();
        await score(job.id, [], { ...parsed, requirements: [] });
        for (const brief of await briefs(job.id)) expect(brief).not.toContain('ASK FIRST:');
    });

    it('treats a job scored without a list as before', async () => {
        const { id } = await scored();
        await query("UPDATE jobs SET analysis = analysis - 'questions'");
        const [tailoring, letter] = await briefs(id);
        expect(tailoring).not.toContain('ASK FIRST');
        expect(tailoring).toContain('save what they confirm with save_stories');
        expect(letter).toMatch(/^ASK FIRST: the posting has must-have conditions/);
        await expect(answer(id, gate)).rejects.toThrow('no question for');
    });
});

describe('unfinished resume entries', () => {
    const entry = (id: string, type: string, extra = {}) => ({ id, type, title: `Title ${id}`, organization: 'Example Org', dateRange: '2023', bullets: ['Did a thing'], isVisible: true, ...extra });
    const keep = (...blocks: object[]) => query('UPDATE resumes SET content = $2 WHERE user_id = $1', [ME, JSON.stringify({ ...resume, blocks: [...resume.blocks, ...blocks] })]);
    const unfinished = async (input = {}) => ((await call('start_interview', input) as string).split('UNFINISHED RESUME ENTRIES')[1] ?? '').split('\n\n')[0];

    it('says what is missing, by type, without storing it', async () => {
        const blocks = [
            entry('a', 'work', { bullets: ['', ' - '] }),
            entry('b', 'volunteer', { title: ' ', organization: '', dateRange: '', bullets: [] }),
            entry('c', 'project', { organization: '', dateRange: '' }),
            entry('d', 'project', { title: '', bullets: null }),
            entry('e', 'work', { dateRange: '', start: '2023-04' }),
            entry('f', 'education', { bullets: [], dateRange: '' }), entry('g', 'skill', { bullets: [] }), entry('h', 'other', { bullets: [] }),
        ];
        await keep(...blocks);
        const missing = async () => Object.fromEntries((await call('get_profile')).resumes[0].blocks.flatMap((block: { id: string; missing?: string[] }) => block.missing ? [[block.id, block.missing]] : []));
        expect(await missing()).toEqual({ a: ['bullets'], b: ['title', 'organization', 'dates', 'bullets'], d: ['title', 'bullets'] });

        await call('save_resume_entries', { entries: [{ id: 'a', title: 'Shelver', missing: ['bullets'] }, { type: 'project', title: 'Map', missing: ['bullets'] }] });
        const [{ content }] = await query('SELECT content FROM resumes WHERE user_id = $1', [ME]);
        expect(JSON.stringify(content)).not.toContain('missing');
        await call('save_resume_entries', { entries: [{ id: 'a', bullets: ['Shelved books'] }] });
        expect(await missing()).not.toHaveProperty('a');
    });

    it('come up in the interview, hidden ones too, before the stories', async () => {
        await keep(entry('a', 'work', { bullets: [''] }), entry('b', 'volunteer', { dateRange: '', isVisible: false }), entry('c', 'work', { title: 'HIDDENMARKER', isVisible: false }));
        const section = await unfinished();
        expect(section).toContain('- [a] work: Title a at Example Org (2023). Missing: bullets\n- [b] volunteer: Title b at Example Org. Missing: dates. Hidden');
        expect(section).toMatch(/before the stories below.*save_resume_entries.*ask before showing it/);
        const interview = await call('start_interview') as string;
        expect(interview).not.toContain('HIDDENMARKER');
        expect(interview).toContain('after the unfinished entries, ask about the ones');

        const { job } = await save();
        const withJob = await call('start_interview', { jobId: job.id }) as string;
        expect(withJob.indexOf('FOCUS ON THIS JOB')).toBeLessThan(withJob.indexOf('UNFINISHED RESUME ENTRIES'));
        expect(await unfinished({ jobId: job.id })).toContain('right after what the job asks for');
    });

    it('are left out when there are none, and hiding is only mentioned when one is hidden', async () => {
        await keep(entry('c', 'work', { isVisible: false }));
        expect(await unfinished()).toBe('');
        expect(await call('start_interview')).toContain('ask first about the ones');
        await keep(entry('a', 'work', { bullets: [] }));
        expect(await unfinished()).not.toMatch(/hidden/i);
    });
});

describe('exact dates', () => {
    const change = (entry: object) => call('save_resume_entries', { entries: [entry] });
    const block = async (id: string) => (await call('get_profile')).resumes[0].blocks.find((item: { id: string }) => item.id === id);

    it('sets, replaces and clears them without changing the printed dates', async () => {
        await change({ id: 'work-1', start: '2024-05-06', startApproximate: true, end: '2024-08' });
        expect(await block('work-1')).toEqual({ ...resume.blocks[1], start: '2024-05-06', startApproximate: true, end: '2024-08' });
        await change({ id: 'work-1', title: 'Planner' });
        expect(await block('work-1')).toMatchObject({ start: '2024-05-06', startApproximate: true });
        await change({ id: 'work-1', start: '2024-05-07', endApproximate: true });
        expect(await block('work-1')).toEqual({ ...resume.blocks[1], title: 'Planner', start: '2024-05-07', end: '2024-08', endApproximate: true });
        await change({ id: 'work-1', endApproximate: false });
        expect(await block('work-1')).not.toHaveProperty('endApproximate');
        await change({ id: 'work-1', start: '', end: '' });
        expect(await block('work-1')).toEqual({ ...resume.blocks[1], title: 'Planner' });
        expect(await block('work-2')).toEqual(resume.blocks[2]);

        const { saved: [added] } = await change({ type: 'work', title: 'Tutor', start: '2023-01', end: '2023-02-28', endApproximate: true });
        expect(await block(added.id)).toMatchObject({ dateRange: '', start: '2023-01', end: '2023-02-28', endApproximate: true });
    });

    it('checks the end against the start, including one already saved', async () => {
        await change({ id: 'work-1', start: '2024-05-10' });
        await expect(change({ id: 'work-1', end: '2024-04' })).rejects.toThrow('before it starts');
        await expect(change({ id: 'work-1', end: '2024-05-09' })).rejects.toThrow('before it starts');
        await expect(change({ type: 'work', title: 'New', start: '2024-02', end: '2024-01-31' })).rejects.toThrow('before it starts');
        await change({ id: 'work-1', end: '2024-05' });
        expect(await block('work-1')).toMatchObject({ start: '2024-05-10', end: '2024-05' });
    });

    it.each(['2024', '2024-13', '2024-02-31', 'May 2024'])('refuses %s', async start => {
        await expect(change({ id: 'work-1', start })).rejects.toThrow();
    });

    it('needs a date to mark as approximate', async () => {
        await expect(change({ id: 'work-1', startApproximate: true })).rejects.toThrow('no start date');
        await expect(change({ id: 'work-1', end: '', endApproximate: true })).rejects.toThrow('no end date');
    });

    it('allows a past end only once the entry is no longer current', async () => {
        await query(`UPDATE resumes SET content = content || '{"candidateProfile": {"signals": [], "stories": [], "currentBlockIds": ["work-1"]}}'`);
        await change({ id: 'work-1', start: '2024-01' });
        await expect(change({ id: 'work-1', end: '2024-08' })).rejects.toThrow('is current on the resume');
        await change({ id: 'work-1', end: '2999-08' });
        await change({ id: 'work-1', end: '2024-08', dateRange: '2024' });
        await expect(change({ id: 'work-1', dateRange: '2024 – Present' })).rejects.toThrow('is current on the resume');
        await change({ id: 'work-1', dateRange: '2024 – Present', end: '' });
        expect(await block('work-1')).toEqual({ ...resume.blocks[1], dateRange: '2024 – Present', start: '2024-01' });
    });
});

it('shows earlier applications to the same employer', async () => {
    const { job } = await save();
    await call('save_score', { id: job.id, job: parsed, result, questions: [] });
    expect((await call('get_job', { id: job.id })).earlierApplications).toEqual([]);
    expect(await call('prepare_cover_letter', { id: job.id })).not.toContain('APPLIED HERE BEFORE');

    await save({ position: 'Bus Scheduler', company: ' METRO ', status: 'rejected' });
    await save({ position: 'Fare Analyst', status: 'saved' });
    await save({ position: 'Map Editor', company: 'Metro Foods', status: 'applied' });
    await query("INSERT INTO jobs (id, user_id, job_title, company, status) VALUES (gen_random_uuid(), $1, 'Not mine', 'Metro', 'applied')", [OTHER]);

    const { earlierApplications } = await call('get_job', { id: job.id });
    expect(earlierApplications).toMatchObject([{ position: 'Bus Scheduler', status: 'rejected' }]);
    expect(await call('prepare_cover_letter', { id: job.id })).toContain('- Bus Scheduler (rejected, ');
});

it('saves writing preferences and gives them to the next letter', async () => {
    const { job } = await save();
    await call('save_score', { id: job.id, job: parsed, result, questions: [] });
    await call('save_writing_preferences', { preferences: 'No contractions.' });
    expect((await call('get_profile')).coverLetterPreferences).toBe('No contractions.');
    expect(await call('prepare_cover_letter', { id: job.id })).toContain('No contractions.');
    expect(await call('prepare_cover_letter', { id: job.id })).toContain('counts here are defaults');
    await call('save_writing_preferences', { preferences: '' });
    expect((await call('get_profile')).coverLetterPreferences).toBeNull();
    expect(await call('prepare_cover_letter', { id: job.id })).not.toContain('counts here are defaults');
    await expect(call('save_writing_preferences', { preferences: 'x'.repeat(1001) })).rejects.toThrow();
});

it('saves, corrects and forgets stories, and gives a letter the ones that fit', async () => {
    const { saved } = await call('save_stories', { stories: [
        { text: 'Rebuilt the cafe roster after two people quit', tags: ['scheduling'] },
        { text: 'Mapped missing bus stops and sent the city a list', tags: ['GIS', 'transit'] },
    ] });
    const [roster, stops] = saved;
    await call('save_stories', { stories: [{ id: stops.id, text: 'Mapped 40 missing bus stops for the city', tags: ['transit'] }] });
    const stories = async () => (await call('get_profile')).resumes[0].candidateProfile.stories.map((story: { text: string }) => story.text);
    expect(await stories()).toEqual(['Rebuilt the cafe roster after two people quit', 'Mapped 40 missing bus stops for the city']);
    await expect(call('save_stories', { stories: [{ id: 'made-up', text: 'x' }] })).rejects.toThrow('No story');

    const { job } = await save();
    await call('save_score', { id: job.id, job: parsed, result, questions: [] });
    const letter = await call('prepare_cover_letter', { id: job.id });
    expect(letter).toContain('Mapped 40 missing bus stops');
    expect(letter).not.toContain('cafe roster');

    const interview = await call('start_interview', { jobId: job.id, topic: 'my mapping work' });
    for (const known of [`[${stops.id}] Mapped 40 missing`, 'Barista', 'G licence', 'my mapping work']) expect(interview).toContain(known);
    expect(await call('start_interview')).not.toContain('FOCUS ON THIS JOB');

    await call('forget', { id: roster.id });
    expect(await stories()).toEqual(['Mapped 40 missing bus stops for the city']);
});

describe('story details', () => {
    const terms = [
        { term: 'Fall', year: 2024, courses: [{ code: 'PLAN 101', title: 'Transit Planning', credits: 3, grade: 'A-' }, { code: 'PLAN 199', title: 'Transit History', credits: 3, grade: 'W' }] },
        { term: 'Winter', year: 2025, courses: [{ code: 'PLAN 150', title: 'Transit Mapping', credits: 3 }] },
    ];
    const add = async (story: object) => (await call('save_stories', { stories: [story] })).saved[0];
    const stories = async () => (await call('get_profile')).resumes[0].candidateProfile.stories;
    const full = {
        text: 'Mapped missing bus stops', tags: ['transit'], result: 'The city fixed 40 stops', skills: ['ms excel', 'GIS', 'Excel'],
        from: { type: 'entry', id: 'work-1' },
    };

    it('saves them with canonical skill names, once each', async () => {
        const saved = await add(full);
        expect(saved).toMatchObject({ ...full, skills: ['Microsoft Excel', 'GIS'] });
        expect(await stories()).toEqual([saved]);
        const plain = await add({ text: 'Served coffee', result: '', skills: [], from: null });
        expect(Object.keys(plain).sort()).toEqual(['approvedAt', 'id', 'source', 'tags', 'text']);
    });

    it.each([
        ['text', 'Mapped bus stops'], ['tags', ['maps']], ['result', 'Nothing changed'], ['skills', ['GIS']], ['from', { type: 'course', code: 'PLAN 101', term: 'Fall 2024' }],
    ])('changes only the %s and keeps the rest', async (field, value) => {
        await call('save_courses', { terms });
        const before = await add(full);
        const other = await add({ text: 'Served coffee' });
        const after = await add({ id: before.id, [field]: value });
        expect(after).toEqual({ ...before, [field]: value, approvedAt: expect.any(Number) });
        expect(await stories()).toEqual([after, other]);
    });

    it('clears a detail, and leaves a story saved by the app with its question and source', async () => {
        const { id } = await add(full);
        const cleared = await add({ id, result: '', skills: [], from: null });
        expect(cleared).toEqual({ id, text: full.text, tags: ['transit'], source: 'profile_interview', approvedAt: expect.any(Number) });
        const old = { id: 'old', text: 'Led a shift', tags: ['retail'], source: 'general_interview', question: 'A time you led?', approvedAt: 1 };
        await query('UPDATE resumes SET content = $1', [JSON.stringify({ ...resume, candidateProfile: { signals: [], stories: [old] } })]);
        expect(await stories()).toEqual([old]);
        expect(await add({ id: 'old', result: 'Sales rose' })).toEqual({ ...old, result: 'Sales rose', approvedAt: expect.any(Number) });
    });

    it('saves nothing when a link or story is wrong', async () => {
        await call('save_courses', { terms });
        const { id } = await add(full);
        const before = await stories();
        for (const [bad, message] of [
            [{ text: 'x', from: { type: 'entry', id: 'made-up' } }, 'No resume entry'],
            [{ text: 'x', from: { type: 'entry', id: 'sum' } }, 'No resume entry'],
            [{ text: 'x', from: { type: 'course', code: 'PLAN 999' } }, 'No course PLAN 999'],
            [{ text: 'x', from: { type: 'course', code: 'PLAN 101', term: 'Winter 2024' } }, 'No course PLAN 101 in Winter 2024'],
            [{ text: 'x', from: { type: 'course', code: 'PLAN 199' } }, 'withdrawn'],
            [{ result: 'No text' }, 'needs text'],
            [{ id }, 'Nothing to change'],
            [{ id: 'made-up', result: 'x' }, 'No story'],
        ] as const) {
            await expect(call('save_stories', { stories: [{ text: 'Fine' }, bad] })).rejects.toThrow(message);
        }
        expect(await stories()).toEqual(before);
    });

    it('asks which term when a course was taken twice', async () => {
        const again = { code: 'PLAN 101', title: 'Transit Planning', credits: 3 };
        await call('save_courses', { terms: [{ term: 'Fall', year: 2024, courses: [again] }, { term: 'Fall', year: 2025, courses: [again] }] });
        await expect(add({ text: 'x', from: { type: 'course', code: 'plan101' } })).rejects.toThrow(/more than once.*Fall 202\d, Fall 202\d/);
        expect((await add({ text: 'x', from: { type: 'course', code: 'plan101', term: 'fall term 2025' } })).from).toEqual({ type: 'course', code: 'PLAN 101', term: 'Fall 2025' });
    });

    it('says when what a story came from is gone, and still lets it be corrected and used', async () => {
        await call('save_courses', { terms });
        const fromEntry = await add(full);
        const fromCourse = await add({ text: 'Drew a transit map', from: { type: 'course', code: 'PLAN 150' } });
        expect(await stories()).toEqual([fromEntry, fromCourse]);
        await query('UPDATE resumes SET content = jsonb_set(content, $1, $2)', ['{blocks}', JSON.stringify([resume.blocks[2]])]);
        await query('DELETE FROM transcripts');
        expect(await stories()).toEqual([{ ...fromEntry, originMissing: true }, { ...fromCourse, originMissing: true }]);
        expect((await add({ id: fromEntry.id, result: 'Fixed 41 stops' })).from).toEqual(full.from);
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        for (const name of ['prepare_resume', 'prepare_cover_letter'] as const) {
            const brief = await call(name, { id: job.id });
            expect(brief).toContain('- Mapped missing bus stops Result: Fixed 41 stops [skills: Microsoft Excel, GIS] [tags: transit]\n');
            expect(brief).not.toContain('PLAN 150');
        }
    });

    it('reaches Claude with the course or entry it came from', async () => {
        await call('save_courses', { terms });
        await add(full);
        await add({ text: 'Drew a transit map', from: { type: 'course', code: 'PLAN 150' } });
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        for (const brief of [await call('prepare_resume', { id: job.id }), await call('prepare_cover_letter', { id: job.id }), await call('start_interview')]) {
            expect(brief).toContain('[from: Planning Assistant at City]');
            expect(brief).toContain('Drew a transit map [from: course Transit Mapping (PLAN 150, Winter 2025, not yet completed)]');
        }
    });
});

describe('matching requirements to proof', () => {
    const [routes, council, french, gate] = ['Plan bus routes', 'Write council reports', 'French', 'Valid G licence'];
    const job = { ...parsed, requirements: [
        { text: french, category: 'skill', priority: 'preferred' },
        { text: council, category: 'experience', priority: 'required' },
        { text: routes, category: 'experience', priority: 'required' },
        ...parsed.requirements,
    ] };
    const none = (requirement: string) => ({ requirement, strength: 'none', proof: [] as object[] });
    /** Every requirement, with these in place of "none". */
    const matching = (found: Record<string, object[]>, strength = 'strong') =>
        job.requirements.map(({ text }) => found[text] ? { requirement: text, strength, proof: found[text] } : none(text));
    const score = (id: string, matches?: object[], extra = {}) => call('save_score', { id, job, result, questions: [], matches, ...extra });
    const stored = async (id: string) => (await call('get_job', { id })).analysis;
    const tell = async (text: string, extra = {}) => (await call('save_stories', { stories: [{ text, ...extra }] })).saved[0].id as string;
    const teach = () => call('save_courses', { terms: [
        { term: 'Fall', year: 2024, courses: [{ code: 'PLAN 101', title: 'Transit Planning', credits: 3, grade: 'A-' }, { code: 'PLAN 199', title: 'Transit History', credits: 3, grade: 'W' }] },
    ] });

    it('gives scoring every story, and what shows each skill', async () => {
        const id = await tell('Rebuilt the cafe roster', { result: 'No missed shifts', from: { type: 'entry', id: 'work-2' } });
        await call('save_skills', { skills: [{ name: 'GIS', evidence: 'Mapped a ward' }] });
        const brief = await call('prepare_scoring', { id: (await save()).job.id });
        expect(brief).toContain(`- [${id}] Rebuilt the cafe roster Result: No missed shifts [from: Barista at Cafe]`);
        expect(brief).toContain('- GIS: Mapped a ward');
        expect(brief).toContain('`matches`');
    });

    it('never takes a passed skill interview for something they did', async () => {
        const generated = 'Verified via AI Interview. Passed 3/3 questions at expert level.';
        await query('INSERT INTO user_skills VALUES ($1, $2, $3, $4)', [ME, 'Mapping', 'expert', generated]);
        await call('save_skills', { skills: [{ name: 'GIS', evidence: `${generated} Mapped a ward` }] });
        const { job: { id } } = await save();
        const briefs = [await call('prepare_scoring', { id })];
        expect(briefs[0]).toContain('WHAT SHOWS THEIR SKILLS:\n- GIS: Mapped a ward\n');
        await score(id, matching({ [routes]: [{ type: 'skill', name: 'Mapping' }, { type: 'skill', name: 'GIS' }] }));
        briefs.push(await call('prepare_resume', { id }), await call('prepare_cover_letter', { id }));
        expect(briefs[2]).toContain('  - Skill: Mapping (expert)\n  - Skill: GIS (expert): Mapped a ward');
        for (const brief of briefs) expect(brief).not.toContain('Verified via');
        expect((await call('get_profile')).skills).toContainEqual({ name: 'Mapping', proficiency: 'expert', evidence: generated });
    });

    it('saves them with the saved spelling of what they point to', async () => {
        await teach();
        const story = { type: 'story', id: await tell('Mapped stops') };
        const { job: { id } } = await save();
        const saved = await score(id, matching({
            [routes]: [story, { type: 'entry', id: 'work-1' }, { type: 'skill', name: 'gis' }, { type: 'course', code: 'plan-101' }],
        }).map(item => ({ ...item, requirement: ` ${item.requirement.toUpperCase()} ` })));
        expect(saved.matchesNote).toBeUndefined();
        expect((await stored(id)).matches).toEqual(matching({
            [routes]: [story, { type: 'entry', id: 'work-1' }, { type: 'skill', name: 'GIS' }, { type: 'course', code: 'PLAN 101', term: 'Fall 2024' }],
        }));
    });

    it('saves nothing when a requirement or its proof is wrong', async () => {
        await teach();
        await query('UPDATE resumes SET content = jsonb_set(content, $1, $2)', ['{blocks,2,isVisible}', 'false']);
        const theirs = { ...resume, candidateProfile: { signals: [], stories: [{ id: 'theirs', text: 'x', tags: [] }] } };
        await query('INSERT INTO resumes VALUES ($1, $2, $3)', [OTHER, 'primary', JSON.stringify(theirs)]);
        const { job: { id } } = await save();
        const fine = matching({});
        for (const [matches, message] of [
            [[...fine, none('Forklift')], 'Not a requirement'],
            [[...fine, none(routes)], 'matched twice'],
            [fine.slice(1), 'Missing: French'],
            [[{ ...fine[0], strength: 'strong' }, ...fine.slice(1)], 'needs proof'],
            [matching({ [routes]: [{ type: 'skill', name: 'GIS' }] }, 'none'), 'needs proof'],
            [matching({ [routes]: [{ type: 'story', id: 'theirs' }] }), 'No story "theirs"'],
            [matching({ [routes]: [{ type: 'entry', id: 'made-up' }] }), 'No visible resume entry'],
            [matching({ [routes]: [{ type: 'entry', id: 'sum' }] }), 'No visible resume entry'],
            [matching({ [routes]: [{ type: 'entry', id: 'work-2' }] }), 'No visible resume entry'],
            [matching({ [routes]: [{ type: 'skill', name: 'Welding' }] }), 'No skill "Welding"'],
            [matching({ [routes]: [{ type: 'course', code: 'PLAN 199' }] }), 'No course PLAN 199'],
        ] as const) await expect(score(id, [...matches])).rejects.toThrow(message);
        expect((await call('get_job', { id })).score).toBeNull();
    });

    it('asks about a required one with no proof, never a preferred one, and always about a must-have', async () => {
        const { job: { id } } = await save();
        const proven = matching({ [routes]: [{ type: 'entry', id: 'work-1' }], [gate]: [{ type: 'skill', name: 'GIS' }] });
        const asked = async (questions: object[] = []) => (await score(id, proven, { questions })).openQuestions.map((item: { requirement: string }) => item.requirement);
        expect(await asked()).toEqual([gate, council]);
        const own = { requirement: council, question: 'Ever written for council?' };
        expect((await score(id, proven, { questions: [own] })).openQuestions).toContainEqual(own);
        await call('save_form_answers', { jobId: id, answers: [{ question: 'Council reports?', answer: 'No', settles: [council] }] });
        expect(await asked()).toEqual([gate]);
    });

    it('replaces them on a rescore, keeping what was saved meanwhile', async () => {
        const { job: { id } } = await save();
        await score(id, matching({ [routes]: [{ type: 'entry', id: 'work-1' }] }));
        beforeScore = () => call('react_to_job', { id, verdict: 'like' });
        const next = matching({ [council]: [{ type: 'skill', name: 'GIS' }] }, 'partial');
        await score(id, next);
        expect(await stored(id)).toMatchObject({ matches: next, reaction: { verdict: 'like' } });
        expect((await score(id)).matchesNote).toContain('No matches were saved');
        expect((await stored(id)).matches).toBeUndefined();
    });

    const briefs = async (id: string): Promise<string[]> => [await call('prepare_resume', { id }), await call('prepare_cover_letter', { id })];
    const count = (brief: string, part: string) => brief.split(part).length - 1;

    it('writes from the matched proof, most important first, each written out once', async () => {
        await teach();
        await call('save_skills', { skills: [{ name: 'GIS', evidence: 'Mapped a ward' }, { name: 'SQL', proficiency: 'expert' }] });
        // Shares no word with the posting, which would have dropped it.
        const quiet = await tell('Calmed an angry crowd', { result: 'Nobody left' });
        await tell('Plan bus routes with GIS for council reports');
        const { job: { id } } = await save({ position: 'Transit Planning Intern' });
        const coursework = 'Coursework in transit planning';
        await score(id, [
            { requirement: french, strength: 'partial', proof: [{ type: 'story', id: quiet }] },
            { requirement: council, strength: 'partial', proof: [{ type: 'story', id: quiet }, { type: 'skill', name: 'GIS' }] },
            { requirement: routes, strength: 'strong', proof: [{ type: 'entry', id: 'work-1' }, { type: 'entry', id: 'work-2' }] },
            { requirement: coursework, strength: 'strong', proof: [{ type: 'course', code: 'PLAN 101' }, { type: 'skill', name: 'GIS' }] },
            none(gate),
        ], { job: { ...job, requirements: [...job.requirements, { text: coursework, category: 'coursework', priority: 'required' }] } });
        for (const brief of await briefs(id)) {
            const proof = brief.slice(brief.indexOf('PROOF FOR EACH REQUIREMENT'), brief.indexOf('NO SAVED PROOF'));
            const order = [routes, coursework, council, french].map(text => proof.indexOf(`] ${text}\n`));
            expect(order).not.toContain(-1);
            expect(order).toEqual([...order].sort((a, b) => a - b));
            for (const once of ['Calmed an angry crowd Result: Nobody left', 'Mapped a ward', 'Mapped bus routes with GIS', 'Served coffee', '(PLAN 101']) expect([once, count(brief, once)]).toEqual([once, 1]);
            expect(count(brief, 'Story 1')).toBe(2);
            expect(brief).toContain('Resume entry work-2 (Barista at Cafe), in the resume below');
            expect(brief).not.toContain('for council reports');
            expect(brief).toMatch(/NO SAVED PROOF.*\n- \[hard_gate\] Valid G licence\n/);
        }
    });

    it("writes out an entry the resume text leaves out", async () => {
        const award = { id: 'award', type: 'other', title: 'Award', organization: 'City', dateRange: '2024', bullets: ['Best route map'], isVisible: true };
        await query('UPDATE resumes SET content = $1', [JSON.stringify({ ...resume, blocks: [...resume.blocks, award] })]);
        const { job: { id } } = await save();
        await score(id, matching({ [routes]: [{ type: 'entry', id: 'award' }] }));
        for (const brief of await briefs(id)) expect(brief).toContain('Resume entry award (Award at City): Best route map');
    });

    it('points to the answer for a requirement one settles, with or without proof', async () => {
        const { job: { id } } = await save();
        await score(id, matching({ [council]: [{ type: 'entry', id: 'work-1' }] }, 'partial'), { questions: [{ requirement: council, question: 'Council reports?' }] });
        await call('save_form_answers', { jobId: id, answers: [
            { question: 'Licence?', answer: 'Yes, class G', settles: [gate] }, { question: 'Council reports?', answer: 'No', settles: [council] },
        ] });
        for (const brief of await briefs(id)) {
            expect(brief).toContain(`- [hard_gate] ${gate} (the user answered this: go by WHAT THE USER ANSWERED)`);
            expect(brief).toContain(`- [required, partial] ${council} (the user answered this: go by WHAT THE USER ANSWERED)\n`);
            expect(brief).toContain(`- [required] ${routes}\n`);
            expect(brief).toContain('Answer: Yes, class G');
        }
    });

    it('says when proof was deleted after scoring', async () => {
        await teach();
        const story = { type: 'story', id: await tell('Mapped stops') };
        const { job: { id } } = await save();
        await score(id, matching({
            [routes]: [story, { type: 'entry', id: 'work-1' }], [council]: [{ type: 'course', code: 'PLAN 101' }], [french]: [{ type: 'skill', name: 'GIS' }], [gate]: [{ type: 'entry', id: 'work-2' }],
        }));
        await call('forget', { id: story.id });
        await call('save_skills', { remove: ['GIS'] });
        await query('DELETE FROM transcripts');
        await call('save_resume_entries', { entries: [{ id: 'work-2', isVisible: false }] });
        for (const brief of await briefs(id)) {
            expect(brief).toContain(`- [required, strong] ${routes} (some of its proof was deleted since)\n  - Resume entry work-1`);
            for (const text of [council, french, gate]) expect(brief).toContain(`] ${text} (its proof was deleted since)`);
            expect(brief).not.toContain('Mapped stops');
        }
    });

    it('offers a few courses that fit the posting, without repeating any', async () => {
        const course = (code: string, title: string, grade?: string) => ({ code, title, credits: 3, grade });
        await call('save_courses', { terms: [{ term: 'Fall', year: 2024, courses: [
            course('PLAN 1', 'Routes and Places', 'A'), course('PLAN 2', 'Bus Networks'), course('BIO 1', 'Marine Biology', 'A'), course('PLAN 3', 'Dropped Routes', 'W'),
            ...[4, 5, 6, 7, 8].map(number => course(`GEO ${number}`, `Routes ${number}`, 'B')),
        ] }] });
        await tell('Ran a survey', { from: { type: 'course', code: 'PLAN 1' } });
        const offered = async (posting: string) => ((await call('prepare_scoring', { id: (await save({ posting, company: posting.slice(-30) })).job.id })).split('OTHER COURSES THAT MAY FIT')[1] ?? '').split('\n\n')[0].split('\n').slice(1);
        expect(await offered('Assistant\nPlan bus routes and maps.')).toEqual([4, 5, 6, 7, 8].map(number => `- Routes ${number} (GEO ${number}, Fall 2024)`));
        expect(await offered('Assistant\nServe coffee.')).toEqual([]);
        // The ones the evidence lists use up the same limit.
        expect(await offered('Intern\nPlan routes. Coursework in routes is required.')).toEqual([]);
    });

    describe('adding a story to a scored job', () => {
        const prove = (id: string, requirement: string, strength: string, extra: object = { text: 'Presented to a board' }) =>
            call('save_stories', { jobId: id, stories: [{ ...extra, proves: [{ requirement, strength }] }] });
        const match = async (id: string, requirement: string) => (await stored(id)).matches.find((item: { requirement: string }) => item.requirement === requirement);
        const link = (id: string) => ({ type: 'story', id });
        const entry = { type: 'entry', id: 'work-1' };
        const scored = async (matches = matching({})) => {
            const { job: { id } } = await save();
            await score(id, matches);
            return id;
        };

        it('uses it at once, closes the question, and reopens it when the story is forgotten', async () => {
            const id = await scored();
            const result = await prove(id, ` ${council.toUpperCase()} `, 'partial');
            const [{ id: story }] = result.saved;
            expect(result.saved[0]).not.toHaveProperty('proves');
            expect(result.note).toContain('score has not changed');
            expect((await call('get_job', { id })).score).toBe(72);
            const asked = (list: { requirement: string }[]) => list.map(item => item.requirement);
            expect(asked(result.openQuestions).sort()).toEqual([routes, gate].sort());
            expect(await match(id, council)).toEqual({ requirement: council, strength: 'partial', proof: [link(story)] });
            for (const brief of await briefs(id)) {
                expect(brief).toContain(`- [required, partial] ${council}\n  - Story 1: Presented to a board`);
                expect(brief).not.toContain(`(requirement: ${council})`);
                expect(brief).toContain(`(requirement: ${gate})`);
                expect(brief).toContain('`proves`');
            }
            expect((await call('get_form_answers')).answers).toEqual([]);
            const { openQuestions } = await call('save_form_answers', { jobId: id, answers: [{ question: 'Licence?', answer: 'Yes', settles: [gate] }] });
            expect(asked(openQuestions)).toEqual([routes]);

            await call('forget', { id: story });
            for (const brief of await briefs(id)) expect(brief).toContain(`(requirement: ${council})`);
        });

        it('keeps asking about a must-have, even with proof', async () => {
            const id = await scored();
            expect((await prove(id, gate, 'strong')).openQuestions).toContainEqual(expect.objectContaining({ requirement: gate }));
            // Read again by the app with other wording, it can no longer be told from an ordinary one.
            await query("UPDATE jobs SET analysis = jsonb_set(analysis, '{distilledJob,requirements}', '[]')");
            for (const brief of await briefs(id)) expect(brief).toContain(`(requirement: ${gate})`);
        });

        it('goes first only when it is stronger, and never lowers a match', async () => {
            const id = await scored(matching({ [council]: [entry] }, 'partial'));
            const add = async (strength: string) => (await prove(id, council, strength, { text: strength })).saved[0].id;
            const partial = await add('partial');
            expect(await match(id, council)).toMatchObject({ strength: 'partial', proof: [entry, link(partial)] });
            const strong = await add('strong');
            expect(await match(id, council)).toMatchObject({ strength: 'strong', proof: [link(strong), entry, link(partial)] });
            const again = await add('strong');
            await prove(id, council, 'partial', { id: strong });
            expect(await match(id, council)).toMatchObject({ strength: 'strong', proof: [link(strong), entry, link(partial), link(again)] });
        });

        it('takes a saved story by ID, without changing it, and moves it up when it proves more', async () => {
            const story = await tell('Presented to a board', { result: 'They agreed' });
            const before = (await call('get_profile')).resumes[0].candidateProfile;
            const id = await scored(matching({ [council]: [entry, link(story)] }, 'partial'));
            await prove(id, council, 'strong', { id: story });
            expect(await match(id, council)).toMatchObject({ strength: 'strong', proof: [link(story), entry] });
            expect((await call('get_profile')).resumes[0].candidateProfile).toEqual(before);
        });

        it('puts the stronger of two new stories first, and forgets the strength of deleted proof', async () => {
            const old = await tell('Old');
            const id = await scored(matching({ [council]: [link(old)] }));
            await call('forget', { id: old });
            const { saved } = await call('save_stories', { jobId: id, stories: ['partial', 'partial'].map(strength => ({ text: strength, proves: [{ requirement: council, strength }] })) });
            expect(await match(id, council)).toEqual({ requirement: council, strength: 'partial', proof: saved.map((item: { id: string }) => link(item.id)) });
            const next = await call('save_stories', { jobId: id, stories: ['partial', 'strong'].map(strength => ({ text: strength, proves: [{ requirement: routes, strength }] })) });
            expect((await match(id, routes)).proof).toEqual([link(next.saved[1].id), link(next.saved[0].id)]);
        });

        it('answers a question about a required skill that had no match', async () => {
            const { job: { id } } = await save();
            const question = { requirement: 'Excel', question: 'Excel?' };
            expect((await score(id, matching({}), { job: { ...job, requiredSkills: [{ name: 'Excel', level: 'expert' }] }, questions: [question] })).openQuestions).toContainEqual(question);
            expect((await prove(id, 'excel', 'strong')).openQuestions).not.toContainEqual(question);
            expect(await match(id, 'Excel')).toMatchObject({ strength: 'strong' });
        });

        it('saves nothing when the job or a requirement is wrong', async () => {
            const id = await scored();
            const { job: { id: old } } = await save({ company: 'Old Metro' });
            await score(old);
            const before = [await query('SELECT content FROM resumes'), await stored(id), await stored(old)];
            await expect(prove(old, council, 'strong')).rejects.toThrow('Score it first');
            await expect(prove('44444444-4444-4444-8444-444444444444', council, 'strong')).rejects.toThrow('No job with that ID');
            await expect(prove(id, 'Forklift', 'strong')).rejects.toThrow('no requirement: Forklift');
            await expect(prove(id, council, 'none')).rejects.toThrow();
            await expect(call('save_stories', { stories: [{ text: 'x', proves: [{ requirement: council, strength: 'strong' }] }] })).rejects.toThrow('Pass jobId');
            await expect(call('save_stories', { jobId: id, stories: [{ text: 'x' }] })).rejects.toThrow('Pass `proves`');
            expect([await query('SELECT content FROM resumes'), await stored(id), await stored(old)]).toEqual(before);
            for (const text of [await call('prepare_resume', { id: old }), await call('start_interview', { jobId: old })]) expect(text).not.toContain('`proves`');
        });

        it('keeps both of two stories saved at once', async () => {
            const id = await scored();
            const saves = await Promise.all(['One', 'Two', 'Three'].map(text => prove(id, council, 'partial', { text })));
            const ids = saves.map(item => item.saved[0].id).sort();
            expect((await match(id, council)).proof.map((item: { id: string }) => item.id).sort()).toEqual(ids);
            expect((await call('get_profile')).resumes[0].candidateProfile.stories).toHaveLength(3);
        });

        /** Saves a story with this happening just before the write. */
        const interrupted = (id: string, requirement: string, meanwhile: () => Promise<unknown>, times = 1) => {
            let left = times;
            const slow = createTools(async (text, params) => {
                if (text.includes("'{matches}'") && left-- > 0) await meanwhile();
                return query(text, params);
            }, renderPdfs);
            return slow.save_stories.run({ jobId: id, stories: [{ text: 'Presented to a board', proves: [{ requirement, strength: 'strong' }] }] });
        };

        it('keeps a score and note saved at the same moment', async () => {
            const id = await scored();
            await interrupted(id, council, async () => {
                await query(`UPDATE jobs SET analysis = analysis || '{"contextNotes": "Met the manager"}' WHERE id = $1`, [id]);
                await score(id, matching({ [routes]: [entry] }), { result: { ...result, compatibilityScore: 90 } });
            });
            expect(await stored(id)).toMatchObject({ compatibilityScore: 90, contextNotes: 'Met the manager' });
            expect(await match(id, routes)).toMatchObject({ strength: 'strong', proof: [entry] });
            expect(await match(id, council)).toMatchObject({ strength: 'strong', proof: [{ type: 'story' }] });
            expect((await call('get_profile')).resumes[0].candidateProfile.stories).toHaveLength(1);
        });

        it('saves neither when the job no longer asks for it, is deleted, or keeps changing', async () => {
            const id = await scored();
            const stories = async () => (await call('get_profile')).resumes[0].candidateProfile?.stories ?? [];
            await expect(interrupted(id, council, () => score(id, [none(gate)], { job: parsed }))).rejects.toThrow('no requirement');
            let turn = 0;
            await expect(interrupted(id, gate, () => score(id, [turn++ % 2 ? none(gate) : { requirement: gate, strength: 'partial', proof: [entry] }], { job: parsed }), 9)).rejects.toThrow('Nothing was saved');
            await expect(interrupted(id, gate, () => query('DELETE FROM jobs WHERE id = $1', [id]))).rejects.toThrow('No job with that ID');
            expect(await stories()).toEqual([]);
        });
    });

    it('works when saved stories are damaged', async () => {
        const stories = [null, { id: 's', text: 'Mapped stops' }];
        await query('UPDATE resumes SET content = $1', [JSON.stringify({ ...resume, candidateProfile: { stories } })]);
        expect((await call('get_profile')).resumes[0].candidateProfile.stories).toEqual(stories);
        const { job: { id } } = await save();
        expect(await call('prepare_scoring', { id })).toContain('- [s] Mapped stops');
        await score(id, matching({ [routes]: [{ type: 'story', id: 's' }] }));
        for (const brief of await briefs(id)) expect(brief).toContain('Story 1: Mapped stops\n');
        expect(await call('start_interview', { jobId: id })).toContain('- [s] Mapped stops');
        expect((await call('save_stories', { stories: [{ id: 's', result: 'Fixed 40' }] })).saved).toMatchObject([{ id: 's', text: 'Mapped stops', result: 'Fixed 40' }]);
    });

    it('copes with matches worded differently from the job the app has read again', async () => {
        const { job: { id } } = await save();
        await score(id, matching({ [routes]: [{ type: 'entry', id: 'work-1' }] }));
        await query("UPDATE jobs SET analysis = jsonb_set(analysis, '{distilledJob,requirements}', '[]')");
        for (const brief of await briefs(id)) expect(brief).toContain(`- [required, strong] ${routes}`);
    });

    it('writes for a job without matches as before', async () => {
        await tell('Mapped transit stops');
        await tell('Calmed an angry crowd');
        const { job: { id } } = await save();
        await score(id);
        for (const brief of await briefs(id)) {
            expect(brief).not.toContain('PROOF');
            expect(brief).toContain('APPROVED CANDIDATE STORIES:\n- Mapped transit stops\n');
            expect(brief).not.toContain('angry crowd');
        }
        expect(await call('start_interview', { jobId: id })).toContain("FOCUS ON THIS JOB. Find what it asks for that the resume");
    });

    it('interviews about what is not fully shown, but not must-haves or what an answer settled', async () => {
        const id = await tell('Mapped stops');
        const { job: { id: planner } } = await save();
        await score(planner, [
            { requirement: routes, strength: 'partial', proof: [{ type: 'story', id }] }, none(council), none(french), none(gate),
        ]);
        const focus = async () => (await call('start_interview', { jobId: planner })).split('FOCUS ON THIS JOB')[1].split('The posting is')[0];
        expect(await focus()).toContain(`in this order:\n- ${routes} (partly shown by Story [${id}])\n- ${council} (no proof yet)\n- ${french} (no proof yet)\nWhen you save a story, pass jobId ${planner}`);
        expect(await focus()).not.toContain(gate);
        await call('save_form_answers', { jobId: planner, answers: [{ question: 'Reports?', answer: 'NOMARKER', settles: [council] }] });
        expect(await focus()).not.toContain(council);
        expect(await call('start_interview', { jobId: planner })).not.toContain('NOMARKER');
    });
});

describe('saving jobs', () => {
    it('stores a job the app will not score by itself', async () => {
        const { job } = await save({ url: 'https://example.com/1' });
        const full = await call('get_job', { id: job.id });
        expect(full).toMatchObject({ posting: POSTING, status: 'saved', score: null, url: 'https://example.com/1' });
        expect(full.analysis).toMatchObject({ awaitingClaude: true, analysisVersion: 1 });
    });

    it('keeps the end of a long posting', async () => {
        const posting = `${'Plan bus routes for the region. '.repeat(1000)}Apply by Friday.`;
        const { job: { id } } = await save({ posting });
        expect((await call('get_job', { id })).posting).toBe(posting);
        expect(await call('prepare_scoring', { id })).not.toContain('Apply by Friday');
        await call('update_job', { id, posting: `${posting} Bring a map.` });
        expect((await call('get_job', { id })).posting).toMatch(/Bring a map\.$/);
    });

    it('returns the existing job for the same link, or the same title and company', async () => {
        const first = await save({ url: 'https://example.com/1' });
        expect(await save({ url: 'https://example.com/1', position: 'Renamed' })).toMatchObject({ alreadySaved: true, job: { id: first.job.id } });
        expect(await save({ company: 'METRO' })).toMatchObject({ alreadySaved: true, job: { id: first.job.id } });
        expect(await save({ url: 'https://example.com/2' })).toMatchObject({ alreadySaved: false });
    });

    it('rejects links that are not web links', async () => {
        await expect(save({ url: 'javascript:alert(1)' })).rejects.toThrow();
    });
});

describe('listing and updating', () => {
    it('filters by status and text, treating % as text', async () => {
        await save();
        await save({ position: 'Analyst', company: 'Bank', status: 'applied' });
        expect((await call('list_jobs')).total).toBe(2);
        expect((await call('list_jobs', { status: 'applied' })).jobs).toMatchObject([{ company: 'Bank' }]);
        expect((await call('list_jobs', { search: 'metro' })).jobs).toMatchObject([{ company: 'Metro' }]);
        expect((await call('list_jobs', { search: '%' })).total).toBe(0);
    });

    it('changes only the given fields, including the copy the app shows', async () => {
        const { job } = await save();
        await call('update_job', { id: job.id, status: 'applied', company: 'Metro North' });
        const full = await call('get_job', { id: job.id });
        expect(full).toMatchObject({ status: 'applied', company: 'Metro North', position: 'Transit Planner', posting: POSTING });
        expect(full.analysis.distilledJob).toMatchObject({ companyName: 'Metro North', roleTitle: 'Transit Planner' });
        await expect(call('update_job', { id: job.id })).rejects.toThrow('Nothing to change');
    });

    it("cannot see or change another person's job", async () => {
        const id = '33333333-3333-4333-8333-333333333333';
        await query("INSERT INTO jobs (id, user_id, job_title, original_text) VALUES ($1, $2, 'Secret', 'text')", [id, OTHER]);
        expect((await call('list_jobs')).total).toBe(0);
        await expect(call('get_job', { id })).rejects.toThrow('No job');
        await expect(call('update_job', { id, status: 'applied' })).rejects.toThrow('No job');
        await expect(call('save_cover_letter', { id, text: 'x' })).rejects.toThrow('No job');
    });
});

it('tailors a resume to one job, and leaves the main resume alone', async () => {
    const { job } = await save();
    await expect(call('prepare_resume', { id: job.id })).rejects.toThrow('Score this job first');
    await call('save_score', { id: job.id, job: parsed, result, questions: [] });
    const brief = await call('prepare_resume', { id: job.id });
    for (const part of ['Lead with GIS', 'BLOCK_ID: work-1', 'Valid G licence']) expect(brief).toContain(part);

    await call('save_tailored_resume', { id: job.id, summary: 'Planner who maps.', entries: [{ id: 'work-1', bullets: ['Mapped routes'] }] });
    await call('save_tailored_resume', { id: job.id, entries: [{ id: 'work-2', bullets: ['Served riders'] }], include: ['work-1', 'work-2'] });
    const kept = { summary: 'Planner who maps.', bullets: { 'work-1': ['Mapped routes'], 'work-2': ['Served riders'] } };
    const analysis = async () => (await call('get_job', { id: job.id })).analysis;
    expect(await analysis()).toMatchObject({ compatibilityScore: 72, recommendedBlockIds: ['work-1', 'work-2'], tailored: kept });
    await call('save_score', { id: job.id, job: parsed, result, questions: [] });
    expect((await analysis()).tailored).toEqual(kept);

    expect((await call('get_profile')).resumes[0].blocks).toEqual(resume.blocks);
    for (const id of ['sum', 'made-up']) await expect(call('save_tailored_resume', { id: job.id, entries: [{ id, bullets: ['x'] }] })).rejects.toThrow('Not an entry');
});

it("keeps the user's notes on a job through every save, and doesn't take them for a score", async () => {
    const { job } = await save();
    const { id } = job;
    const analysis = async () => (await call('get_job', { id })).analysis;
    await query('UPDATE jobs SET analysis = $2 WHERE id = $1', [id, JSON.stringify({ contextNotes: 'Mention the move' })]);
    await expect(call('react_to_job', { id, verdict: 'like' })).rejects.toThrow('Score this job first');
    await expect(call('prepare_cover_letter', { id })).rejects.toThrow('Score this job first');
    await call('update_job', { id, status: 'applied', company: 'Metro Transit' });
    await call('save_score', { id, job: parsed, result, questions: [] });
    await call('react_to_job', { id, verdict: 'like' });
    await call('save_tailored_resume', { id, summary: 'Planner who maps.' });
    expect(await call('prepare_cover_letter', { id, notes: 'Keep it short' })).toMatch(/Mention the move\s+Keep it short/);
    await call('save_cover_letter', { id, text: 'I plan routes.' });
    expect(await analysis()).toMatchObject({ compatibilityScore: 72, contextNotes: 'Mention the move' });
});

it('keeps a P.S. in a saved letter, with one sign-off', async () => {
    const { job: { id } } = await save();
    const { coverLetter } = await call('save_cover_letter', { id, text: 'I plan routes.\n\nRegards,\nJohn Doe\n\nP.S. I start in May.' });
    expect(coverLetter).toMatch(/I plan routes\.\n\nSincerely,\n[^\n]+\n\nP\.S\. I start in May\.$/);
    expect(coverLetter).not.toContain('John Doe');
    const unsigned = await call('save_cover_letter', { id, replace: true, text: 'I plan routes.\n\nP.S. I start in May.' });
    expect(unsigned.coverLetter).toBe(coverLetter);
});

it('gives a letter every entry picked for the job, and never offers the summary as one', async () => {
    const extras = Array.from({ length: 9 }, (_, i) => ({ id: `extra-${i}`, type: 'work', title: `Bus route planner ${i}`, organization: 'City', dateRange: '2024', bullets: ['Plan bus routes with GIS'], isVisible: true }));
    const garden = { id: 'garden', type: 'project', title: 'Garden Ledger', organization: '', dateRange: '2023', bullets: ['Kept accounts in QuickBooks'], isVisible: true };
    await query('UPDATE resumes SET content = $1', [JSON.stringify({ ...resume, blocks: [...resume.blocks, ...extras, garden] })]);
    await query("INSERT INTO user_skills VALUES ($1, 'QuickBooks', 'comfortable', '')", [ME]);
    const { job } = await save();
    await call('save_score', { id: job.id, job: parsed, questions: [], result: { ...result, recommendedBlockIds: ['sum', ...extras.map(extra => extra.id), 'garden'] } });

    const letter = await call('prepare_cover_letter', { id: job.id });
    for (const id of [...extras.map(extra => extra.id), 'garden']) expect(letter).toContain(`BLOCK_ID: ${id}\n`);
    expect(letter).toContain('- QuickBooks (comfortable)');

    const picked = (await call('prepare_resume', { id: job.id })).match(/ENTRIES IT PICKED: (.*)/)[1].split(', ');
    expect(picked).not.toContain('sum');
    await call('save_tailored_resume', { id: job.id, include: picked });
});

it('dates a job by the local day it was saved', async () => {
    vi.stubEnv('TZ', 'America/Toronto');
    try {
        const { job } = await save();
        await query("UPDATE jobs SET date_added = '2026-03-04T01:00:00Z'");
        expect((await call('get_job', { id: job.id })).dateAdded).toBe('2026-03-03');
    } finally {
        vi.unstubAllEnvs();
    }
});

describe('scoring', () => {
    it('hands over the posting and resume evidence', async () => {
        const { job } = await save();
        const brief = await call('prepare_scoring', { id: job.id });
        expect(brief).toContain('Plan bus routes with GIS.');
        expect(brief).toContain('BLOCK_ID: work-1');
        expect(brief).toContain('- GIS: expert');
    });

    it('stores a score in the shape the app reads and clears the unscored marker', async () => {
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        const full = await call('get_job', { id: job.id });
        expect(full.score).toBe(72);
        expect(full.analysis.awaitingClaude).toBeUndefined();
        expect(full.analysis).toMatchObject({ bestResumeProfileId: 'primary', recommendedBlockIds: ['work-1'], distilledJob: { hardGates: ['Valid G licence'], isAiBanned: false } });
        expect((await query('SELECT fit_score, canonical_role, resume_id FROM jobs'))[0]).toEqual({ fit_score: 72, canonical_role: 'Transit Planner', resume_id: 'primary' });
    });

    it('keeps an applied job applied, and accepts a score of 0', async () => {
        const { job } = await save({ status: 'applied' });
        await call('save_score', { id: job.id, job: parsed, questions: [], result: { ...result, compatibilityScore: 0 } });
        expect(await call('get_job', { id: job.id })).toMatchObject({ status: 'applied', score: 0 });
    });

    it('warns when the posting bans AI-written applications', async () => {
        const { job } = await save({ posting: `${POSTING}\nDo not use AI to write your application.` });
        expect((await call('save_score', { id: job.id, job: parsed, result, questions: [] })).warning).toContain('may not allow AI');
        expect(await call('prepare_cover_letter', { id: job.id })).toMatch(/^STOP/);
    });

    it('keeps a note, reaction, tailored text and answer saved while it was being saved', async () => {
        const { job } = await save();
        const ask = [{ requirement: 'Valid G licence', question: 'Do you hold a G licence?' }];
        await call('save_score', { id: job.id, job: parsed, result, questions: ask, interest: { level: 'high', reason: 'Close by' } });
        beforeScore = async () => {
            await query(`UPDATE jobs SET analysis = analysis || '{"contextNotes": "Met the manager"}' WHERE id = $1`, [job.id]);
            await call('react_to_job', { id: job.id, verdict: 'like' });
            await call('save_tailored_resume', { id: job.id, summary: 'Route planner.' });
            await call('save_form_answers', { jobId: job.id, answers: [{ question: 'G licence?', answer: 'Yes', settles: ['Valid G licence'] }] });
        };
        const { openQuestions } = await call('save_score', { id: job.id, job: parsed, result: { ...result, compatibilityScore: 80 }, questions: ask });
        expect(openQuestions).toEqual([]);
        const { analysis } = await call('get_job', { id: job.id });
        expect(analysis).toMatchObject({
            compatibilityScore: 80, contextNotes: 'Met the manager', reaction: { verdict: 'like' }, tailored: { summary: 'Route planner.' },
            questions: [{ requirement: 'Valid G licence', answerId: expect.any(String) }],
        });
        // What a new score clears.
        expect(analysis.interest).toBeUndefined();
    });

    it('keeps an answer saved while the job is read again to save its score', async () => {
        const { job } = await save();
        const ask = [{ requirement: 'Valid G licence', question: 'Do you hold a G licence?' }];
        await call('save_score', { id: job.id, job: parsed, result, questions: ask });
        let reads = 0;
        beforeJobRead = async () => {
            if (++reads !== 2) return;
            beforeJobRead = null;
            // Long enough for a read started at the same time to finish first.
            await new Promise(resolve => setTimeout(resolve, 50));
            await call('save_form_answers', { jobId: job.id, answers: [{ question: 'G licence?', answer: 'Yes', settles: ['Valid G licence'] }] });
        };
        expect((await call('save_score', { id: job.id, job: parsed, result, questions: ask })).openQuestions).toEqual([]);
    });

    it.each(['NULL', `'null'`])('scores a job whose analysis is %s', async empty => {
        const { job } = await save();
        await query(`UPDATE jobs SET analysis = ${empty} WHERE id = $1`, [job.id]);
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        expect(await call('get_job', { id: job.id })).toMatchObject({ score: 72 });
    });

    it('says so when the job is deleted before the score is saved', async () => {
        const { job } = await save();
        beforeScore = () => query('DELETE FROM jobs WHERE id = $1', [job.id]);
        await expect(call('save_score', { id: job.id, job: parsed, result, questions: [] })).rejects.toThrow('No job with that ID');
    });

    it('finds a ban that an older score missed', async () => {
        const { job } = await save({ posting: `${POSTING}\nDo not use AI to write your application.` });
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        await query(`UPDATE jobs SET analysis = jsonb_set(analysis, '{distilledJob,isAiBanned}', 'false') WHERE id = $1`, [job.id]);
        expect(await call('prepare_resume', { id: job.id })).toMatch(/^STOP.*Do not use AI/);
        expect(await call('prepare_cover_letter', { id: job.id })).toMatch(/^STOP.*Do not use AI/);
    });

    it('finds an AI ban at the end of a long posting', async () => {
        const { job } = await save({ posting: `${'Plan bus routes for the region.\n'.repeat(500)}Do not use AI to write your application.` });
        expect((await call('save_score', { id: job.id, job: parsed, result, questions: [] })).warning).toContain('may not allow AI');
    });
});

describe('learning what the user wants', () => {
    it('remembers facts beside existing ones, where the app shows them, and forgets on request', async () => {
        const { saved } = await call('remember', { facts: [{ category: 'preference', value: 'Prefers public-sector teams' }] });
        await call('remember', { facts: [{ category: 'direction', value: 'Moving toward transit planning' }] });
        const profile = async () => (await call('get_profile')).resumes[0];
        const context = (await profile()).candidateProfile;
        expect(context).toMatchObject({ signals: [], stories: [] });
        expect(context.facts).toMatchObject([
            { value: 'Prefers public-sector teams', status: 'confirmed', source: 'profile_interview' },
            { value: 'Moving toward transit planning' },
        ]);
        await call('forget', { id: saved[0].id });
        expect((await profile()).candidateProfile.facts).toMatchObject([{ value: 'Moving toward transit planning' }]);
        expect((await profile()).blocks).toEqual(resume.blocks);
        await expect(call('forget', { id: saved[0].id })).rejects.toThrow('No remembered fact');
    });

    it('adds and changes resume entries, leaving everything else alone', async () => {
        await call('remember', { facts: [{ category: 'preference', value: 'Wants hybrid work' }] });
        const { saved } = await call('save_resume_entries', { entries: [
            { id: 'work-1', dateRange: '2024 – 2025' },
            { type: 'volunteer', title: 'Tutor', organization: 'Library', bullets: ['Helped learners'] },
        ] });
        expect(saved).toHaveLength(2);
        const [profile] = (await call('get_profile')).resumes;
        expect(profile.blocks).toEqual([
            resume.blocks[0],
            { ...resume.blocks[1], dateRange: '2024 – 2025' },
            resume.blocks[2],
            { id: expect.any(String), type: 'volunteer', title: 'Tutor', organization: 'Library', dateRange: '', bullets: ['Helped learners'], isVisible: true, missing: ['dates'] },
        ]);
        expect(profile.candidateProfile.facts).toHaveLength(1);
    });

    it('clears the current mark when an entry gets an end date', async () => {
        await query(`UPDATE resumes SET content = content || '{"candidateProfile": {"signals": [], "stories": [], "currentBlockIds": ["work-1", "work-2"]}}'`);
        await call('save_resume_entries', { entries: [{ id: 'work-1', dateRange: '2024 – 2025' }, { id: 'work-2', dateRange: '2020 – Present' }] });
        expect((await call('get_profile')).resumes[0].candidateProfile.currentBlockIds).toEqual(['work-2']);
    });

    it.each([
        ['an unknown entry', { id: 'nope', title: 'X' }, 'No resume entry'],
        ['an empty change', { id: 'work-1' }, 'Nothing to change'],
        ['a new entry with no title', { type: 'work' }, 'needs a type and a title'],
        ['a second summary', { type: 'summary', title: 'Me' }, 'one summary'],
    ])('refuses %s without saving the rest', async (_name, entry, message) => {
        await expect(call('save_resume_entries', { entries: [{ id: 'work-2', title: 'Changed' }, entry] })).rejects.toThrow(message);
        expect((await call('get_profile')).resumes[0].blocks).toEqual(resume.blocks);
    });

    it('keeps reactions through a rescore and uses them, with the facts, for the next job', async () => {
        const { job } = await save();
        await call('react_to_job', { id: job.id, verdict: 'pass', reason: 'Too much driving' });
        await call('save_score', { id: job.id, job: parsed, result, questions: [], interest: { level: 'low', reason: 'Lots of driving' } });
        expect((await call('list_jobs')).jobs).toMatchObject([{ reaction: 'pass', interest: 'low', score: 72 }]);
        expect((await call('get_profile')).jobReactions).toMatchObject([{ verdict: 'pass', company: 'Metro', reason: 'Too much driving' }]);

        await call('remember', { facts: [{ category: 'preference', value: 'Wants hybrid work' }] });
        const next = await save({ company: 'City' });
        const brief = await call('prepare_scoring', { id: next.job.id });
        expect(brief).toContain('Passed on Transit Planner at Metro: Too much driving');
        expect(brief).toContain('Wants hybrid work');
    });

    it('does not ask for a guess when nothing is known yet', async () => {
        const { job } = await save();
        expect(await call('prepare_scoring', { id: job.id })).toContain('Leave out the `interest` argument');
    });
});

it('scores and drafts when the database has no transcripts table', async () => {
    await db.exec('ALTER TABLE transcripts RENAME TO transcripts_away');
    try {
        const { job } = await save();
        await call('prepare_scoring', { id: job.id });
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        expect(await call('prepare_cover_letter', { id: job.id })).toContain('Mapped bus routes');
    } finally {
        await db.exec('ALTER TABLE transcripts_away RENAME TO transcripts');
    }
});

describe('courses', () => {
    const fall = {
        term: 'Fall', year: 2024, courses: [
            { code: 'PLAN 101', title: 'Transit Planning', credits: 3, grade: 'A-' },
            { code: 'PLAN 150', title: 'Transit Mapping', credits: 3 },
            { code: 'PLAN 199', title: 'Transit History', credits: 3, grade: 'Withdrew' },
        ],
    };
    const rows = async (user = ME) => await query('SELECT id, university, program, content FROM transcripts WHERE user_id = $1 ORDER BY updated_at DESC', [user]) as
        { id: string; university: string | null; program: string | null; content: { semesters: { term: string; year: number; courses: { code: string; grade: string }[] }[]; dateUploaded: number } }[];
    const grades = async () => Object.fromEntries((await rows())[0].content.semesters.flatMap(item => item.courses.map(course => [`${course.code} ${item.term} ${item.year}`, course.grade])));

    it('saves a new list in the shape the app reads, without inventing a GPA', async () => {
        expect((await call('get_profile')).transcript).toBeNull();
        const saved = await call('save_courses', { terms: [fall], university: 'Example University', program: 'Planning' });
        expect(saved).toMatchObject({ added: 3, updated: 0 });
        const [row, ...others] = await rows();
        expect(others).toEqual([]);
        expect(row).toMatchObject({ university: 'Example University', program: 'Planning' });
        expect(row.content).toEqual({
            id: expect.any(String), university: 'Example University', program: 'Planning', dateUploaded: expect.any(Number),
            semesters: [{ term: 'Fall', year: 2024, courses: [
                { code: 'PLAN 101', title: 'Transit Planning', credits: 3, grade: 'A-' },
                { code: 'PLAN 150', title: 'Transit Mapping', credits: 3, grade: '' },
                { code: 'PLAN 199', title: 'Transit History', credits: 3, grade: 'W' },
            ] }],
        });
        const { transcript } = await call('get_profile');
        expect(transcript.cgpa).toBeUndefined();
        expect(transcript.terms[0].courses.map((course: { status: string }) => course.status)).toEqual(['completed', 'upcoming', 'withdrawn']);
        expect(['', 'W'].map(grade => getGradePoint(grade))).toEqual([null, null]);
    });

    it('updates a course sent again and keeps everything not mentioned', async () => {
        await query('INSERT INTO transcripts (user_id, university, content) VALUES ($1, $2, $3)', [ME, 'Example University', JSON.stringify({
            id: 't', university: 'Example University', studentName: 'Sam Lee', cgpa: 3.5, rawText: 'RAWMARKER', dateUploaded: 9_000_000_000_000,
            semesters: [{ term: 'Fall 2024', year: 2024, semesterGpa: 3.7, courses: [
                { code: 'plan101', title: 'Transit Planning', credits: 3, grade: '', term: 'Fall 2024', status: 'upcoming' },
                { code: 'HIST 100', title: 'Old Towns', credits: 3, grade: '85' },
            ] }],
        })]);
        const saved = await call('save_courses', { terms: [
            { term: 'fall', year: 2024, courses: [{ code: 'PLAN 101', grade: 'A' }] },
            { term: 'Winter', year: 2025, courses: [{ code: 'GEOG 200', title: 'Maps', credits: 3 }] },
        ] });
        expect(saved).toMatchObject({ added: 1, updated: 1 });
        const all = await rows();
        expect(all).toHaveLength(1);
        expect(all[0].content).toEqual({
            id: 't', university: 'Example University', studentName: 'Sam Lee', cgpa: 3.5, rawText: 'RAWMARKER', dateUploaded: 9_000_000_002_000,
            semesters: [
                { term: 'Winter', year: 2025, courses: [{ code: 'GEOG 200', title: 'Maps', credits: 3, grade: '' }] },
                { term: 'Fall 2024', year: 2024, semesterGpa: 3.7, courses: [
                    { code: 'plan101', title: 'Transit Planning', credits: 3, grade: 'A', term: 'Fall 2024' },
                    { code: 'HIST 100', title: 'Old Towns', credits: 3, grade: '85' },
                ] },
            ],
        });
        expect(JSON.stringify(await call('get_profile'))).not.toContain('RAWMARKER');
    });

    it('never drops a grade that is left out, and clears one only when told to', async () => {
        await call('save_courses', { terms: [fall] });
        await call('save_courses', { terms: [{ ...fall, courses: [{ code: 'PLAN 101', title: 'Transit Planning I' }] }] });
        expect(await grades()).toMatchObject({ 'PLAN 101 Fall 2024': 'A-' });
        await call('save_courses', { terms: [{ ...fall, courses: [{ code: 'PLAN 101', grade: '' }, { code: 'PLAN 150', grade: 'In Progress' }] }] });
        expect(await grades()).toEqual({ 'PLAN 101 Fall 2024': '', 'PLAN 150 Fall 2024': '', 'PLAN 199 Fall 2024': 'W' });
    });

    it('asks before saving what may be the same course twice, and accepts a retake', async () => {
        await call('save_courses', { terms: [fall] });
        const retake = { term: 'Winter', year: 2025, courses: [{ code: 'PLAN 199', title: 'Transit History', credits: 3, grade: 'B' }] };
        await expect(call('save_courses', { terms: [retake] })).rejects.toThrow('already saved in Fall 2024');
        await expect(call('save_courses', { terms: [{ ...fall, courses: [{ code: 'AP/PLAN 101', title: 'Transit planning', credits: 3 }] }] })).rejects.toThrow('looks like PLAN 101');
        expect(Object.keys(await grades())).toHaveLength(3);
        await call('save_courses', { terms: [{ ...fall, courses: [{ code: 'PLAN 199' }] }, retake] });
        expect(await grades()).toMatchObject({ 'PLAN 199 Fall 2024': 'W', 'PLAN 199 Winter 2025': 'B' });
        expect(Object.keys(await grades())).toHaveLength(4);
    });

    it('saves nothing when part of the list is wrong', async () => {
        const course = fall.courses[0];
        const send = (courses: object[], extra = {}) => call('save_courses', { terms: [{ ...fall, ...extra, courses }] });
        await expect(send([course, { code: 'NEW 1', credits: 3 }])).rejects.toThrow('needs a title and credits');
        await expect(send([course, { ...course, code: 'plan-101' }])).rejects.toThrow('listed twice');
        await expect(send([{ ...course, grade: 'WF' }])).rejects.toThrow('Use W');
        await expect(send([course], { term: 'Fall 2024' })).rejects.toThrow('Put the year');
        expect(await rows()).toEqual([]);
    });

    it('keeps both of two saves made at once', async () => {
        const winter = { term: 'Winter', year: 2025, courses: [{ code: 'GEOG 200', title: 'Maps', credits: 3 }] };
        const summer = { term: 'Summer', year: 2025, courses: [{ code: 'GEOG 300', title: 'More Maps', credits: 3 }] };
        await Promise.all([fall, winter, summer].map(term => call('save_courses', { terms: [term] })));
        expect(await rows()).toHaveLength(1);
        expect((await rows())[0].content.semesters.map(item => item.term)).toEqual(['Summer', 'Winter', 'Fall']);
    });

    it("updates the row the readers use, and leaves other people's alone", async () => {
        const content = (code: string) => JSON.stringify({ id: code, dateUploaded: 1, semesters: [{ term: 'Fall', year: 2024, courses: [{ code, title: code, credits: 3, grade: 'B' }] }] });
        await query("INSERT INTO transcripts (user_id, content, updated_at) VALUES ($1, $2, '2024-01-01'), ($1, $3, '2025-01-01'), ($4, $5, now())", [ME, content('OLD 1'), content('LAST 1'), OTHER, content('THEIRS 1')]);
        const theirs = await rows(OTHER);
        await call('save_courses', { terms: [fall] });
        const [newest, older] = await rows();
        expect(newest.content.semesters[0].courses.map(course => course.code)).toEqual(['LAST 1', 'PLAN 101', 'PLAN 150', 'PLAN 199']);
        expect(older.content).toEqual(JSON.parse(content('OLD 1')));
        expect(await rows(OTHER)).toEqual(theirs);
    });

    it('reaches scoring and letters: completed, not finished yet, and never a withdrawn one', async () => {
        await call('save_courses', { terms: [fall], university: 'Example University', program: 'Planning' });
        const { job: { id } } = await save({ position: 'Transit Planning Intern' });
        const job = { ...parsed, roleTitle: 'Transit Planning Intern', requirements: [{ text: 'Coursework in transit planning', category: 'coursework', priority: 'required' }] };
        await call('save_score', { id, job, result, questions: [] });
        for (const brief of [await call('prepare_scoring', { id }), await call('prepare_cover_letter', { id })]) {
            expect(brief).toMatch(/Transit Planning \(PLAN 101\)/);
            expect(brief).toContain('Upcoming coursework (not yet completed): Transit Mapping (PLAN 150)');
            expect(brief).not.toContain('Transit History');
        }
    });

    it('stay out of a letter for a job they do not fit', async () => {
        const course = (code: string, title: string) => ({ code, title, credits: 3 });
        await call('save_courses', { university: 'Example University', program: 'Urban Planning', terms: [{ term: 'Fall', year: 2027, courses: [
            course('PLAN 300', 'Community Design'), course('PLAN 310', 'Land Use Law'), course('GEOG 330', 'Spatial Methods'), course('BUS 100', 'Records Management'),
        ] }] });
        const { job: { id } } = await save({ position: 'General Clerk' });
        const job = { ...parsed, roleTitle: 'General Clerk', companyName: 'Example Hospital', keySkills: ['Records'], coreResponsibilities: ['Plan the daily mail run', 'Handle registration and logistics'],
            requirements: [{ text: 'High school or university', category: 'education', priority: 'required' }] };
        await call('save_score', { id, job, result, questions: [] });
        const letter = await call('prepare_cover_letter', { id });
        // Their program is in the job details, which must not make every course in it fit.
        expect(letter).toContain('Urban Planning at Example University');
        expect(letter).toContain('Records Management (BUS 100)');
        expect(letter).not.toMatch(/PLAN 3|GEOG 330/);
    });

    it('reach scoring for any posting that asks for education they show, and no other', async () => {
        await call('save_courses', { terms: [fall], university: 'Example University', program: 'Planning' });
        const brief = async (posting: string) => {
            const { job: { id } } = await save({ position: 'Senior Transit Planner', company: posting.slice(-40), posting });
            return await call('prepare_scoring', { id }) as string;
        };
        const duties = 'Senior Transit Planner\nLead transit planning with internal teams, in cooperation with the region, to a high degree of accuracy.';
        for (const ask of ['Degree in transit planning or a related field.', 'Four-year degree in transit planning and related experience.', 'Relevant coursework is an asset.', 'Currently pursuing a degree in transit planning.']) {
            const text = await brief(`${duties}\n${ask}`);
            expect(text).toMatch(/Transit Planning \(PLAN 101\)/);
            expect(text).toContain('Upcoming coursework (not yet completed): Transit Mapping (PLAN 150)');
            expect(text).not.toContain('Transit History');
        }
        for (const none of ['Ten years of experience.', "Bachelor's degree or equivalent.", 'Degree in accounting and 5 years of transit planning experience.',
            'Degree in accounting and strong business development skills.', 'Undergraduate degree in accounting.']) {
            // Still offered as proof for a match, but not as something the posting asks for.
            const [asked, offered] = (await brief(`${duties}\n${none}`)).split('OTHER COURSES THAT MAY FIT');
            expect(asked).not.toContain('PLAN 1');
            expect(offered).toContain('- Transit Planning (PLAN 101, Fall 2024)\n- Transit Mapping (PLAN 150, Fall 2024, not yet completed)\n');
            expect(offered).not.toContain('Transit History');
        }
        expect(await brief('Transit Planning Intern\nMust be currently enrolled in a post-secondary program.')).toContain('- Planning at Example University (some courses not yet completed)');
    });
});

describe('cover letters', () => {
    it('needs a score first', async () => {
        const { job } = await save();
        await expect(call('prepare_cover_letter', { id: job.id })).rejects.toThrow('Score this job first');
    });

    it('asks about must-have conditions and uses only the recommended experience', async () => {
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        const brief = await call('prepare_cover_letter', { id: job.id, notes: 'Mention my move to Toronto' });
        expect(brief).toMatch(/^ASK FIRST/);
        expect(brief).toContain('Mapped bus routes with GIS');
        expect(brief).not.toContain('Served coffee');
        expect(brief).toContain('Mention my move to Toronto');
        expect(brief).toContain('- GIS (expert)');
    });

    it('adds the greeting and sign-off, and will not overwrite a letter unless told to', async () => {
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result, questions: [] });
        const review = { decision: 'Strong', feedback: ['Clear'] };
        const { coverLetter } = await call('save_cover_letter', { id: job.id, text: 'I plan routes.', review });
        expect(coverLetter).toBe('Dear Dana Smith,\n\nI plan routes.\n\nSincerely,\nSam Lee');
        await expect(call('save_cover_letter', { id: job.id, text: 'New.' })).rejects.toThrow('already has a cover letter');
        expect(await call('get_job', { id: job.id })).toMatchObject({ coverLetter, coverLetterReview: { decision: 'Strong', strengths: [] } });
        await call('save_cover_letter', { id: job.id, text: 'New.', replace: true });
        expect((await call('get_job', { id: job.id })).coverLetter).toContain('New.');
    });
});

describe('where an application stands', () => {
    const gate = 'Valid G licence';
    const skill = 'Microsoft Access';
    const job2 = { ...parsed, requirements: [...parsed.requirements, { text: skill, category: 'skill', priority: 'required' }] };
    const questions = [{ requirement: gate, question: 'Do you hold a G licence?' }, { requirement: skill, question: 'Have you used Microsoft Access?' }];
    const added = async (extra = {}) => (await save(extra)).job.id as string;
    const scored = async (asked: object[] = [], job: object = parsed, extra = {}) => {
        const id = await added(extra);
        await call('save_score', { id, job, result, questions: asked });
        return id;
    };
    const writeBoth = async (id: string) => {
        await call('save_tailored_resume', { id, summary: 'Route planner.' });
        await call('save_cover_letter', { id, text: 'I plan routes.' });
    };
    const check = (id: string) => call('prepare_application', { id });

    it('sends an unscored job to scoring, with its deadline unknown', async () => {
        const id = await added();
        const state = await check(id);
        expect(state).toMatchObject({ stop: [], deadline: 'Unknown until the job is scored', done: [], ask: [], next: `Call prepare_scoring with id ${id}.` });
        expect(state.left).toEqual(expect.arrayContaining(['Tailored resume', 'Cover letter']));
        expect(state.formQuestions).toContain('get_form_answers');
        await query('UPDATE jobs SET original_text = NULL, description = NULL');
        expect((await check(id)).next).toContain('update_job');
    });

    it('lists every open question at once', async () => {
        const id = await scored(questions, job2);
        const state = await check(id);
        expect(state.ask).toEqual(questions);
        expect(state.left).toContain('Questions: 2 to ask');
        expect(state.next).toMatch(/^First follow `formQuestions`.*Ask the user everything in `ask` and from that check in one numbered list, in one message/);
        expect(state.next).toContain(`jobId ${id}`);
        expect(state.next).toContain(`Call prepare_resume with id ${id}.`);
    });

    it('asks the must-haves of a job scored without a list, without a way to loop', async () => {
        const id = await scored();
        await query("UPDATE jobs SET analysis = analysis - 'questions'");
        const state = await check(id);
        expect(state.ask).toEqual([{ requirement: gate, question: `Do you meet this requirement: ${gate}?` }]);
        expect(state.done).not.toContain('Questions: none open');
        expect(state.next).toContain('without jobId');
        expect(state.next).not.toContain('settles');
        expect(state.next).toContain(`Call prepare_resume with id ${id}.`);
    });

    it('goes on to the letter, then the PDFs, and takes a score of 0 as scored', async () => {
        const id = await added();
        await call('save_score', { id, job: { ...parsed, requirements: [], applicationDeadline: '2027-01-15' }, result: { ...result, compatibilityScore: 0 }, questions: [] });
        expect((await check(id)).next).toMatch(/^First follow `formQuestions`.*Call prepare_resume/);
        await call('save_tailored_resume', { id, include: ['work-1'] });
        const half = await check(id);
        expect(half).toMatchObject({ deadline: '2027-01-15', next: `Call prepare_cover_letter with id ${id}.` });
        expect(half.done).toEqual(['Score: 0', 'Questions: none open', 'Tailored resume']);

        await call('save_cover_letter', { id, text: 'I plan routes.' });
        const ready = await check(id);
        expect(ready.done).toContain('Cover letter');
        expect(ready.left).toEqual([expect.stringMatching(/^PDFs: saving them isn't recorded/)]);
        expect(ready.next).toContain(`save_application_pdfs with id ${id}`);
        expect(ready.next).toContain('files: "combined"');

        const online = createTools(query, renderPdfs, undefined, ME, false).prepare_application;
        const away = JSON.stringify(await online.run({ id }));
        expect(away).toContain('on their computer');
        expect(away).not.toContain('save_application_pdfs');
    });

    it('says to stop when they already applied or passed, and names earlier applications', async () => {
        await added({ position: 'Scheduler', status: 'applied' });
        const id = await scored();
        await writeBoth(id);
        await call('react_to_job', { id, verdict: 'pass', reason: 'Too far' });
        await call('update_job', { id, status: 'applied' });
        const state = await check(id);
        expect(state.stop).toEqual(['Already applied: status applied.', 'The user passed on this job: Too far']);
        expect(state.earlierApplications).toMatchObject([{ position: 'Scheduler' }]);
        expect(state.next).toMatch(/^Tell the user what is in `stop` and ask whether to go on/);
        expect(Object.keys(state)[0]).toBe('stop');
    });

    it('says to stop when the posting may ban AI-written applications', async () => {
        const id = await added({ posting: `${POSTING}\nDo not use AI to write your application.` });
        const state = await check(id);
        expect(state.stop).toEqual([expect.stringMatching(/^STOP.*Do not use AI/)]);
        expect(state.next).toContain('prepare_scoring');
    });

    it('takes an application from Notion, and says when Notion cannot be reached', async () => {
        const url = 'https://jobs.example/view?jobId=7';
        const id = await added({ url });
        const load = vi.fn<LoadApplications>().mockResolvedValue([{ url, pageUrl: 'https://notion.example/page', status: 'Submitted', submitted: '2026-01-05', interview: null, decision: null }]);
        const notion = createTools(query, renderPdfs, load).prepare_application;
        expect(await notion.run({ id })).toMatchObject({
            stop: ['Already applied: status Submitted, applied 2026-01-05.'],
            job: { status: 'applied', notionStatus: 'Submitted', dateApplied: '2026-01-05' },
        });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        load.mockRejectedValue(new Error('Notion answered 503'));
        expect(await notion.run({ id })).toMatchObject({ stop: [], notionNote: expect.stringContaining("Couldn't reach Notion") });
        vi.restoreAllMocks();
    });

    it("refuses another user's job, and returns no unlinked form answer", async () => {
        const theirs = '33333333-3333-4333-8333-333333333333';
        await query('INSERT INTO jobs (id, user_id) VALUES ($1, $2)', [theirs, OTHER]);
        await expect(check(theirs)).rejects.toThrow('No job with that ID');
        await expect(createTools(query, renderPdfs, undefined, OTHER).prepare_application.run({ id: theirs })).rejects.toThrow('no access');

        const id = await scored(questions, job2);
        await call('save_form_answers', { answers: [{ question: 'QUESTIONMARKER?', answer: 'ANSWERMARKER', note: 'NOTEMARKER' }] });
        const before = await check(id);
        expect(before).not.toHaveProperty('answered');
        expect(before.next).not.toContain('`answered`');

        await call('save_form_answers', { jobId: id, answers: [{ question: 'Licence?', answer: 'Rather not, and not sure', note: 'Any employer', settles: [gate] }] });
        const state = await check(id);
        expect(state.ask).toEqual([questions[1]]);
        expect(state.answered).toEqual([{ requirement: gate, question: 'Licence?', answer: 'Rather not, and not sure', note: 'Any employer' }]);
        expect(state.next).toMatch(/^Read `answered` \(information only.*doesn't clearly meet its requirement.*Call prepare_resume/);
        expect(JSON.stringify(state)).not.toContain('MARKER');

        await call('react_to_job', { id, verdict: 'pass' });
        expect((await check(id)).next).toMatch(/^Tell the user what is in `stop`.*Read `answered`/);

        // A requirement the job now only prefers is left out.
        await query(`UPDATE jobs SET analysis = jsonb_set(analysis, '{distilledJob,requirements,0,priority}', '"preferred"') WHERE id = $1`, [id]);
        expect(await check(id)).not.toHaveProperty('answered');
    });
});

it('refuses to guess when there is not exactly one admin', async () => {
    await query('UPDATE profiles SET is_admin = true');
    await expect(call('list_jobs')).rejects.toThrow('exactly one admin');
});

describe('application PDFs', () => {
    const REPO = path.resolve(import.meta.dirname, '..');
    let folder: string;
    beforeEach(async () => {
        folder = await realpath(await mkdtemp(path.join(tmpdir(), 'navigator-test-')));
        renderPdfs.mockReset().mockImplementation(async documents =>
            documents.map(({ kind }) => ({ data: Buffer.from(kind), pages: 1, fontMissing: false })));
    });
    afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

    const ready = async (): Promise<string> => {
        await call('save_contact_details', { email: 'sam@example.com', phone: '555-0100' });
        const { job: { id } } = await save();
        await call('save_score', { id, job: parsed, result, questions: [] });
        await call('save_tailored_resume', { id, summary: 'Route planner.', entries: [{ id: 'work-1', bullets: ['Mapped 40 routes'] }] });
        await call('save_cover_letter', { id, text: 'I plan routes.' });
        return id;
    };

    it('prints the chosen entries with their tailored text, and the letter with its recipient', async () => {
        const id = await ready();
        const target = path.join(folder, 'new', 'Metro');
        const { saved, warning } = await call('save_application_pdfs', { id, folder: target });
        expect(warning).toBeUndefined();
        expect(saved).toEqual([
            { kind: 'resume', path: path.join(target, 'Sam-Lee-Resume-Metro-Transit-Planner.pdf'), pages: 1 },
            { kind: 'letter', path: path.join(target, 'Sam-Lee-Cover-Letter-Metro-Transit-Planner.pdf'), pages: 1 },
        ]);
        expect(await readFile(saved[1].path, 'utf8')).toBe('letter');
        const [[resumeDocument, letterDocument]] = renderPdfs.mock.calls[0] as unknown as [[{ props: { blocks: { id: string; bullets: string[] }[] } }, { props: object }]];
        expect(resumeDocument).toMatchObject({ props: { header: { name: 'Sam Lee', email: 'sam@example.com', phone: '555-0100' } } });
        expect(resumeDocument.props.blocks.map(block => [block.id, block.bullets])).toEqual([['sum', ['Route planner.']], ['work-1', ['Mapped 40 routes']]]);
        expect(letterDocument.props).toMatchObject({ roleTitle: 'Transit Planner', companyName: 'Metro', recipientName: 'Dana Smith', content: expect.stringContaining('I plan routes.') });
    });

    it("prints an entry's own bullets where the tailored ones are damaged", async () => {
        const id = await ready();
        await query(`UPDATE jobs SET analysis = jsonb_set(analysis, '{tailored}', $2::jsonb) WHERE id = $1`,
            [id, JSON.stringify({ summary: { text: 'Planner' }, bullets: { 'work-1': { bullets: ['Lost'] } } })]);
        await call('save_application_pdfs', { id, folder, files: 'resume' });
        expect(renderPdfs.mock.calls[0][0][0]).toMatchObject({ props: { blocks: [{ id: 'sum', bullets: ['Planner'] }, { id: 'work-1', bullets: ['Mapped bus routes with GIS'] }] } });
    });

    it('keeps an existing file unless told to replace it, and replaces a link instead of following it', async () => {
        const id = await ready();
        const file = path.join(folder, 'Sam-Lee-Resume-Metro-Transit-Planner.pdf');
        const elsewhere = path.join(folder, 'elsewhere.txt');
        await writeFile(elsewhere, 'mine');
        await symlink(elsewhere, file);
        await expect(call('save_application_pdfs', { id, folder })).rejects.toThrow('already exists');
        expect(renderPdfs).not.toHaveBeenCalled();
        await call('save_application_pdfs', { id, folder, files: 'resume', overwrite: true });
        expect(await readFile(file, 'utf8')).toBe('resume');
        expect(await readFile(elsewhere, 'utf8')).toBe('mine');
        expect(await readdir(folder)).toHaveLength(2);
    });

    it('saves one file with the letter first, and counts the pages of each part', async () => {
        const id = await ready();
        renderPdfs.mockImplementation(async documents => documents.map((document, index) =>
            ({ data: Buffer.from(document.kind), pages: [1, 2, 3][index], fontMissing: false })));
        const { saved } = await call('save_application_pdfs', { id, folder, files: 'combined' });
        const file = path.join(folder, 'Sam-Lee-Cover-Letter-and-Resume-Metro-Transit-Planner.pdf');
        expect(saved).toEqual([{ kind: 'combined', path: file, pages: 3, letterPages: 1, resumePages: 2 }]);
        expect(await readFile(file, 'utf8')).toBe('combined');
        expect(await readdir(folder)).toHaveLength(1);
        const combined = renderPdfs.mock.calls[0][0][2];
        expect(combined).toMatchObject({ kind: 'combined', parts: [{ kind: 'letter' }, { kind: 'resume' }] });
    });

    it('takes a name for the combined file that stays a PDF in the folder', async () => {
        const id = await ready();
        const saveAs = async (fileName: string, extra = {}) =>
            (await call('save_application_pdfs', { id, folder, files: 'combined', fileName, ...extra })).saved[0].path;
        expect(await saveAs('Lee, Sam, Summer Student 2027')).toBe(path.join(folder, 'Lee-Sam-Summer-Student-2027.pdf'));
        expect(await saveAs('../../outside.PDF')).toBe(path.join(folder, 'outside.pdf'));
        expect(await saveAs('/etc/run.sh')).toBe(path.join(folder, 'etc-run-sh.pdf'));
        await expect(saveAs('outside')).rejects.toThrow('already exists');
        expect(await saveAs('outside', { overwrite: true })).toBe(path.join(folder, 'outside.pdf'));
        expect(await readdir(folder)).toHaveLength(3);
        await expect(call('save_application_pdfs', { id, folder, fileName: 'Mine' })).rejects.toThrow('only for files: "combined"');
    });

    it('needs both parts for one file', async () => {
        const { job: { id } } = await save();
        await call('save_score', { id, job: parsed, result, questions: [] });
        const combined = () => call('save_application_pdfs', { id, folder, files: 'combined' });
        await expect(combined()).rejects.toThrow('no tailored resume');
        await call('save_tailored_resume', { id, summary: 'Route planner.' });
        await expect(combined()).rejects.toThrow('no cover letter');
        expect(renderPdfs).not.toHaveBeenCalled();
    });

    it('says what is missing before starting Chrome', async () => {
        const { job: { id } } = await save();
        await call('save_score', { id, job: parsed, result, questions: [] });
        await expect(call('save_application_pdfs', { id, folder, files: 'resume' })).rejects.toThrow('no tailored resume');
        await expect(call('save_application_pdfs', { id, folder, files: 'letter' })).rejects.toThrow('no cover letter');
        await call('save_cover_letter', { id, text: 'I plan routes.' });
        await expect(call('save_application_pdfs', { id, folder })).rejects.toThrow('no tailored resume');
        await expect(call('save_application_pdfs', { id, folder, files: 'letter' })).rejects.toThrow('no email');
        expect(renderPdfs).not.toHaveBeenCalled();

        // Like the app, it falls back to the account's own email.
        await query('INSERT INTO neon_auth."user" VALUES ($1, $2)', [ME, 'account@example.com']);
        await call('save_application_pdfs', { id, folder, files: 'letter' });
        expect(renderPdfs.mock.calls[0][0]).toMatchObject([{ kind: 'letter', props: { userProfile: { email: 'account@example.com' } } }]);
        await query('DELETE FROM neon_auth."user"');
    });

    it('says when the font did not load', async () => {
        renderPdfs.mockResolvedValue([{ data: Buffer.from('letter'), pages: 1, fontMissing: true }]);
        expect((await call('save_application_pdfs', { id: await ready(), folder, files: 'letter' })).warning).toContain('Inter font');
    });

    it('never writes inside this public repo', async () => {
        const inside = path.join(REPO, 'made-up', 'folder');
        await symlink(REPO, path.join(folder, 'link'));
        await mkdir(path.join(folder, 'real'));
        const swapped = path.join(path.dirname(REPO), path.basename(REPO).toUpperCase());
        for (const bad of [REPO, inside, path.join(folder, 'link'), path.join(folder, 'link', 'new'), `${folder}/real/../link/mcp`, `${REPO}-other/../${path.basename(REPO)}`]) {
            await expect(resolveOutputFolder(bad)).rejects.toThrow('public');
        }
        // Only where upper and lower case name the same folder, as on a Mac.
        if (process.platform === 'darwin') await expect(resolveOutputFolder(swapped)).rejects.toThrow('public');
        await expect(resolveOutputFolder('Documents')).rejects.toThrow('full path');
        await expect(resolveOutputFolder('~someone/Documents')).rejects.toThrow('full path');
        expect(await resolveOutputFolder(`${REPO}-Internal-made-up/pdf`)).toBe(`${REPO}-Internal-made-up/pdf`);
        expect(await resolveOutputFolder('~/made-up-folder')).toBe(path.join(await realpath(homedir()), 'made-up-folder'));
        await writeFile(path.join(folder, 'file'), '');
        await expect(resolveOutputFolder(path.join(folder, 'file'))).rejects.toThrow('not a folder');
    });

    it('makes file names that cannot leave the folder', () => {
        expect(pdfFileName('Zoë O\'Neil', 'Resume', '../../etc/passwd', 'Planner / GIS: "Level 2"')).toBe('Zoe-ONeil-Resume-etc-passwd-Planner-GIS-Level-2.pdf');
        expect(pdfFileName('李雷', 'Resume', '..', '\0/')).toBe('李雷-Resume.pdf');
        expect(pdfFileName('', null, '...')).toBe('Document.pdf');
        expect(Buffer.byteLength(pdfFileName('長'.repeat(300), 'Resume', 'x'.repeat(300), '😀 '.repeat(90) + 'é'.repeat(300)))).toBeLessThan(255);
    });
});

describe('statuses kept in Notion', () => {
    const link = (id: number) => `https://jobs.example/view?jobId=${id}`;
    const row = (id: number, status: string, submitted: string | null = null) =>
        ({ url: link(id), pageUrl: 'https://notion.example/page', status, submitted, interview: null, decision: null });
    const load = vi.fn<LoadApplications>();
    const notion = createTools(query, renderPdfs, load);
    const ask = async (name: keyof typeof notion, input: unknown = {}) => {
        const tool = notion[name];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return await (tool.run as (value: unknown) => Promise<any>)(tool.input.parse(input));
    };
    const add = async (id: number, position: string, status = 'saved') =>
        (await call('save_job', { position, company: 'Metro', posting: POSTING, url: link(id), status })).job.id as string;
    const stored = async (id: string) => (await query('SELECT status, location FROM jobs WHERE id = $1', [id]))[0];

    beforeEach(() => { load.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('lists, filters and counts by them, only for the account that keeps them', async () => {
        const planner = await add(1, 'Planner');
        await add(2, 'Scheduler', 'applied');
        await add(3, 'Analyst', 'applied');
        load.mockResolvedValue([row(1, 'Submitted', '2026-01-05'), row(2, 'Screening', '2026-01-02'), row(9, 'Interview')]);

        const applied = await ask('list_jobs', { status: 'applied', limit: 1 });
        expect(load).toHaveBeenCalledWith(ME);
        expect(applied.total).toBe(2);
        expect(applied.jobs).toHaveLength(1);
        expect((await ask('list_jobs', { status: 'saved' })).total).toBe(0);
        const { jobs } = await ask('list_jobs', { status: 'interview' });
        expect(jobs).toMatchObject([{ position: 'Scheduler', status: 'interview', notionStatus: 'Screening', dateApplied: '2026-01-02' }]);
        expect(await ask('get_job', { id: planner })).toMatchObject({ status: 'applied', notionStatus: 'Submitted', dateApplied: '2026-01-05' });
        expect(await stored(planner)).toMatchObject({ status: 'saved' });
    });

    it('counts earlier applications by them', async () => {
        const id = await add(1, 'Planner');
        await add(2, 'Submitted one');
        await add(3, 'Expired unsent', 'applied');
        await add(4, 'Still to do', 'applied');
        load.mockResolvedValue([row(2, 'Submitted', '2026-01-05'), row(3, 'Expired'), row(4, 'Next')]);
        const { earlierApplications } = await ask('get_job', { id });
        expect(earlierApplications).toMatchObject([{ position: 'Submitted one', status: 'applied', notionStatus: 'Submitted', dateApplied: '2026-01-05' }]);
        expect(earlierApplications).toHaveLength(1);

        await ask('save_score', { id, job: parsed, result, questions: [] });
        const instructions = await ask('prepare_cover_letter', { id });
        expect(instructions).toContain('- Submitted one (Submitted, applied 2026-01-05)');
        expect(instructions).not.toContain('Expired unsent');
    });

    it('refuses to change a status kept there, whatever else was passed', async () => {
        const tracked = await add(1, 'Planner');
        const other = await add(2, 'Scheduler');
        load.mockResolvedValue([row(1, 'Submitted')]);
        await expect(ask('update_job', { id: tracked, status: 'interview', location: 'Elsewhere' })).rejects.toThrow('kept in Notion');
        await expect(ask('update_job', { id: other, status: 'interview', url: link(1) })).rejects.toThrow('kept in Notion');
        expect(await stored(tracked)).toEqual({ status: 'saved', location: null });
        await ask('update_job', { id: tracked, location: 'Elsewhere' });
        await ask('update_job', { id: other, status: 'interview' });
        expect(await stored(tracked)).toEqual({ status: 'saved', location: 'Elsewhere' });
        expect(await stored(other)).toMatchObject({ status: 'interview' });
    });

    it("says so and uses Navigator's own when Notion can't be reached", async () => {
        const id = await add(1, 'Planner', 'applied');
        load.mockRejectedValue(new Error('Notion answered 503'));
        const listed = await ask('list_jobs', { status: 'applied' });
        expect(listed).toMatchObject({ total: 1, jobs: [{ status: 'applied' }], notionNote: expect.stringContaining("Couldn't reach Notion") });
        expect(await ask('get_job', { id })).toMatchObject({ status: 'applied', notionNote: expect.any(String) });
        expect(await ask('update_job', { id, status: 'offer' })).toMatchObject({ job: { status: 'offer' }, notionNote: expect.any(String) });
        await ask('save_score', { id, job: parsed, result, questions: [] });
        expect(await ask('prepare_cover_letter', { id })).toContain("TELL THE USER: Couldn't reach Notion");
    });

    it('changes nothing for an account that keeps none', async () => {
        const id = await add(1, 'Planner', 'applied');
        load.mockResolvedValue(null);
        expect(await ask('list_jobs')).toEqual(await call('list_jobs'));
        expect(await ask('get_job', { id })).toEqual(await call('get_job', { id }));
    });
});
