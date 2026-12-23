import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfFileName, resolveOutputFolder } from './pdfFiles';
import type { RenderPdfs } from './renderPdf';
import { createTools, type Query } from './tools';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const POSTING = 'Transit Planner\nPlan bus routes with GIS.\nMust hold a valid G licence.\nYou will write reports for council.';

let db: PGlite;
const query: Query = async (text, params) => (await db.query<Record<string, unknown>>(text, params as unknown[])).rows;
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
        CREATE TABLE user_skills (user_id uuid, name text, proficiency text, evidence text);
        CREATE TABLE transcripts (user_id uuid, content jsonb, updated_at timestamptz);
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
    await db.exec('DELETE FROM jobs; DELETE FROM resumes; DELETE FROM user_skills; DELETE FROM profiles;');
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
        await call('save_score', { id: job.id, job: parsed, result });
        for (const name of ['get_job', 'prepare_resume', 'prepare_cover_letter'] as const) outputs.push(await call(name, { id: job.id }));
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
    await call('save_score', { id: job.id, job: parsed, result });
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
    await call('save_score', { id: job.id, job: parsed, result });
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
    await call('save_score', { id: job.id, job: parsed, result });
    const letter = await call('prepare_cover_letter', { id: job.id });
    expect(letter).toContain('Mapped 40 missing bus stops');
    expect(letter).not.toContain('cafe roster');

    const interview = await call('start_interview', { jobId: job.id, topic: 'my mapping work' });
    for (const known of [`[${stops.id}] Mapped 40 missing`, 'Barista', 'G licence', 'my mapping work']) expect(interview).toContain(known);
    expect(await call('start_interview')).not.toContain('FOCUS ON THIS JOB');

    await call('forget', { id: roster.id });
    expect(await stories()).toEqual(['Mapped 40 missing bus stops for the city']);
});

describe('saving jobs', () => {
    it('stores a job the app will not score by itself', async () => {
        const { job } = await save({ url: 'https://example.com/1' });
        const full = await call('get_job', { id: job.id });
        expect(full).toMatchObject({ posting: POSTING, status: 'saved', score: null, url: 'https://example.com/1' });
        expect(full.analysis).toMatchObject({ awaitingClaude: true, analysisVersion: 1 });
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
    await call('save_score', { id: job.id, job: parsed, result });
    const brief = await call('prepare_resume', { id: job.id });
    for (const part of ['Lead with GIS', 'BLOCK_ID: work-1', 'Valid G licence']) expect(brief).toContain(part);

    await call('save_tailored_resume', { id: job.id, summary: 'Planner who maps.', entries: [{ id: 'work-1', bullets: ['Mapped routes'] }] });
    await call('save_tailored_resume', { id: job.id, entries: [{ id: 'work-2', bullets: ['Served riders'] }], include: ['work-1', 'work-2'] });
    const kept = { summary: 'Planner who maps.', bullets: { 'work-1': ['Mapped routes'], 'work-2': ['Served riders'] } };
    const analysis = async () => (await call('get_job', { id: job.id })).analysis;
    expect(await analysis()).toMatchObject({ compatibilityScore: 72, recommendedBlockIds: ['work-1', 'work-2'], tailored: kept });
    await call('save_score', { id: job.id, job: parsed, result });
    expect((await analysis()).tailored).toEqual(kept);

    expect((await call('get_profile')).resumes[0].blocks).toEqual(resume.blocks);
    for (const id of ['sum', 'made-up']) await expect(call('save_tailored_resume', { id: job.id, entries: [{ id, bullets: ['x'] }] })).rejects.toThrow('Not an entry');
});

it('gives a letter every entry picked for the job, and never offers the summary as one', async () => {
    const extras = Array.from({ length: 9 }, (_, i) => ({ id: `extra-${i}`, type: 'work', title: `Bus route planner ${i}`, organization: 'City', dateRange: '2024', bullets: ['Plan bus routes with GIS'], isVisible: true }));
    const garden = { id: 'garden', type: 'project', title: 'Garden Ledger', organization: '', dateRange: '2023', bullets: ['Kept accounts in QuickBooks'], isVisible: true };
    await query('UPDATE resumes SET content = $1', [JSON.stringify({ ...resume, blocks: [...resume.blocks, ...extras, garden] })]);
    await query("INSERT INTO user_skills VALUES ($1, 'QuickBooks', 'comfortable', '')", [ME]);
    const { job } = await save();
    await call('save_score', { id: job.id, job: parsed, result: { ...result, recommendedBlockIds: ['sum', ...extras.map(extra => extra.id), 'garden'] } });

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
        await call('save_score', { id: job.id, job: parsed, result });
        const full = await call('get_job', { id: job.id });
        expect(full.score).toBe(72);
        expect(full.analysis.awaitingClaude).toBeUndefined();
        expect(full.analysis).toMatchObject({ bestResumeProfileId: 'primary', recommendedBlockIds: ['work-1'], distilledJob: { hardGates: ['Valid G licence'], isAiBanned: false } });
        expect((await query('SELECT fit_score, canonical_role, resume_id FROM jobs'))[0]).toEqual({ fit_score: 72, canonical_role: 'Transit Planner', resume_id: 'primary' });
    });

    it('keeps an applied job applied, and accepts a score of 0', async () => {
        const { job } = await save({ status: 'applied' });
        await call('save_score', { id: job.id, job: parsed, result: { ...result, compatibilityScore: 0 } });
        expect(await call('get_job', { id: job.id })).toMatchObject({ status: 'applied', score: 0 });
    });

    it('warns when the posting bans AI-written applications', async () => {
        const { job } = await save({ posting: `${POSTING}\nDo not use AI to write your application.` });
        expect((await call('save_score', { id: job.id, job: parsed, result })).warning).toContain('may not allow AI');
        expect(await call('prepare_cover_letter', { id: job.id })).toMatch(/^STOP/);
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
            { id: expect.any(String), type: 'volunteer', title: 'Tutor', organization: 'Library', dateRange: '', bullets: ['Helped learners'], isVisible: true },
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
        await call('save_score', { id: job.id, job: parsed, result, interest: { level: 'low', reason: 'Lots of driving' } });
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
        await call('save_score', { id: job.id, job: parsed, result });
        expect(await call('prepare_cover_letter', { id: job.id })).toContain('Mapped bus routes');
    } finally {
        await db.exec('ALTER TABLE transcripts_away RENAME TO transcripts');
    }
});

describe('cover letters', () => {
    it('needs a score first', async () => {
        const { job } = await save();
        await expect(call('prepare_cover_letter', { id: job.id })).rejects.toThrow('Score this job first');
    });

    it('asks about must-have conditions and uses only the recommended experience', async () => {
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result });
        const brief = await call('prepare_cover_letter', { id: job.id, notes: 'Mention my move to Toronto' });
        expect(brief).toMatch(/^ASK FIRST/);
        expect(brief).toContain('Mapped bus routes with GIS');
        expect(brief).not.toContain('Served coffee');
        expect(brief).toContain('Mention my move to Toronto');
        expect(brief).toContain('- GIS (expert)');
    });

    it('adds the greeting and sign-off, and will not overwrite a letter unless told to', async () => {
        const { job } = await save();
        await call('save_score', { id: job.id, job: parsed, result });
        const review = { decision: 'Strong', feedback: ['Clear'] };
        const { coverLetter } = await call('save_cover_letter', { id: job.id, text: 'I plan routes.', review });
        expect(coverLetter).toBe('Dear Dana Smith,\n\nI plan routes.\n\nSincerely,\nSam Lee');
        await expect(call('save_cover_letter', { id: job.id, text: 'New.' })).rejects.toThrow('already has a cover letter');
        expect(await call('get_job', { id: job.id })).toMatchObject({ coverLetter, coverLetterReview: { decision: 'Strong', strengths: [] } });
        await call('save_cover_letter', { id: job.id, text: 'New.', replace: true });
        expect((await call('get_job', { id: job.id })).coverLetter).toContain('New.');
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
        await call('save_score', { id, job: parsed, result });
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

    it('says what is missing before starting Chrome', async () => {
        const { job: { id } } = await save();
        await call('save_score', { id, job: parsed, result });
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
