import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const ME = '11111111-1111-4111-8111-111111111111';
const state = vi.hoisted(() => ({ db: null as unknown as PGlite }));
vi.mock('@neondatabase/serverless', () => ({
    neon: () => async (strings: TemplateStringsArray, ...values: unknown[]) => (await state.db.sql(strings, ...values)).rows,
}));
vi.mock('../../api/_lib/verifyAuth.js', () => ({
    verifyUser: async () => '11111111-1111-4111-8111-111111111111',
    getCorsHeaders: () => ({}),
    AuthError: class extends Error {},
}));

import proxy from '../../api/gemini-proxy';

const gemini = vi.fn();
const ok = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }));
const ask = (body: Record<string, unknown>) => proxy.fetch(new Request('https://app.test/api', { method: 'POST', body: JSON.stringify({ payload: { contents: [] }, ...body }) }));
const analyses = async () => (await state.db.query<{ n: number }>('SELECT job_analyses_count AS n FROM profiles')).rows[0].n;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeAll(async () => {
    vi.stubGlobal('fetch', gemini); // never reaches the real, paid API
    vi.stubEnv('GEMINI_API_KEY', 'test');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.db = new PGlite();
    await state.db.exec(`
        CREATE TABLE profiles (id uuid PRIMARY KEY, subscription_tier text, is_admin boolean DEFAULT false, is_tester boolean DEFAULT false, job_analyses_count int DEFAULT 0);
        CREATE TABLE logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, event_type text, model_name text, status text, metadata jsonb, created_at timestamptz DEFAULT now());
        CREATE TABLE daily_usage (user_id uuid, date date, request_count int, token_count int, PRIMARY KEY (user_id, date));
        CREATE FUNCTION check_analysis_limit(uuid, text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"allowed": true}'::jsonb $$;
        CREATE FUNCTION increment_analysis_count(p uuid) RETURNS void LANGUAGE sql AS $$ UPDATE profiles SET job_analyses_count = job_analyses_count + 1 WHERE id = p $$;
        CREATE FUNCTION decrement_analysis_count(p uuid) RETURNS void LANGUAGE sql AS $$ UPDATE profiles SET job_analyses_count = job_analyses_count - 1 WHERE id = p $$;
    `);
});
afterAll(async () => { await state.db.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
beforeEach(async () => {
    gemini.mockReset().mockImplementation(async () => ok());
    await state.db.exec(`DELETE FROM logs; DELETE FROM profiles; INSERT INTO profiles (id, subscription_tier) VALUES ('${ME}', 'plus')`);
});

it('counts interviews, not the calls inside them', async () => {
    for (let call = 0; call < 5; call++) expect((await ask({ task: 'interview', interviewId: id(1) })).status).toBe(200);
    for (let call = 0; call < 5; call++) expect((await ask({ task: 'interview', interviewId: id(2) })).status).toBe(200);
    expect((await ask({ task: 'interview', interviewId: id(3) })).status).toBe(429);
    expect((await ask({ task: 'interview' })).status).toBe(429);
    expect(gemini).toHaveBeenCalledTimes(10);
});

it('stops one interview ID being reused forever', async () => {
    await state.db.query(
        `INSERT INTO logs (user_id, event_type, metadata, created_at)
         SELECT $1, 'interview_generation', jsonb_build_object('source', 'proxy', 'interview_id', CASE WHEN n = 1 THEN $3::text ELSE $2::text END), now()
         FROM generate_series(1, 41) n`, [ME, id(1), id(2)]);
    expect(await (await ask({ task: 'interview', interviewId: id(1) })).json()).toMatchObject({ reason: 'monthly_interview_limit' });
    expect(gemini).not.toHaveBeenCalled();
});

it('gives the analysis back when the AI answer cannot be read', async () => {
    gemini.mockResolvedValue(new Response('<html>'));
    expect((await ask({ task: 'analysis' })).status).toBe(500);
    expect(await analyses()).toBe(0);
});

it('does not treat career projections as job analyses', async () => {
    expect((await ask({ task: 'generation' })).status).toBe(200);
    expect(await analyses()).toBe(0);
    expect(JSON.parse(gemini.mock.calls[0][1].body).systemInstruction).toBeUndefined();
});

it('does not let the caller choose the model', async () => {
    await ask({ task: 'embedding', model: 'expensive-model' });
    expect(gemini.mock.calls[0][0]).toContain('/gemini-embedding-001:embedContent');
});
