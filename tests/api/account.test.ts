import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteAccount, exportPage, parseCursor, type Query, type Transaction } from '../../api/_lib/accountData';

// Nothing here may reach a real database: the driver is replaced outright.
const driver = vi.hoisted(() => ({ query: vi.fn(), transaction: vi.fn() }));
const auth = vi.hoisted(() => ({ AuthError: class extends Error {}, verifyUser: vi.fn() }));
vi.mock('@neondatabase/serverless', () => ({ neon: () => driver }));
vi.mock('../../api/_lib/verifyAuth.js', () => ({ ...auth, getCorsHeaders: () => ({}) }));
import account from '../../api/account';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const USER_TABLES = ['jobs', 'resumes', 'transcripts', 'role_models', 'target_jobs', 'user_skills', 'daily_usage', 'feedback', 'rd_modeling_feedback', 'logs', 'mcp_grants'];
const EMAIL_TABLES = ['contact_messages', 'waitlist'];

let db: PGlite;
const query: Query = async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows;
const transaction: Transaction = async (statements) => {
    await db.transaction(async (tx) => {
        for (const { text, params } of statements) await tx.query(text, params);
    });
};

const rowsOf = async (table: string) => (await db.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM ${table} t ORDER BY 1`)).rows.map(r => r.row);
const snapshot = async () => Object.fromEntries(await Promise.all(
    ['neon_auth."user"', 'neon_auth.session', 'neon_auth.account', 'profiles', 'mcp_tokens', ...USER_TABLES, ...EMAIL_TABLES]
        .map(async table => [table, await rowsOf(table)] as const),
));
const exportAll = async (userId: string, pageBytes?: number) => {
    const tables: Record<string, Record<string, unknown>[]> = {};
    let next: string | null = null;
    let pages = 0;
    do {
        const page = await exportPage(query, userId, parseCursor(next)!, pageBytes);
        for (const [name, rows] of Object.entries(page.tables)) {
            tables[name] = (tables[name] ?? []).concat(rows as Record<string, unknown>[]);
        }
        next = page.next;
        pages += 1;
    } while (next && pages < 1000);
    return { tables, pages };
};

beforeAll(async () => {
    db = new PGlite();
    const owned = (name: string, extra = 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(),') =>
        `CREATE TABLE ${name} (${extra} user_id uuid REFERENCES profiles(id) DEFERRABLE INITIALLY DEFERRED, note text);`;
    await db.exec(`
        CREATE SCHEMA neon_auth;
        CREATE TABLE neon_auth."user" (id uuid PRIMARY KEY, email text, "emailVerified" boolean);
        CREATE TABLE neon_auth.session (id serial PRIMARY KEY, "userId" uuid REFERENCES neon_auth."user"(id) ON DELETE CASCADE, token text);
        CREATE TABLE neon_auth.account (id serial PRIMARY KEY, "userId" uuid REFERENCES neon_auth."user"(id) ON DELETE CASCADE, password text);
        CREATE TABLE neon_auth.verification (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), identifier text, value text);
        CREATE TABLE profiles (id uuid PRIMARY KEY REFERENCES neon_auth."user"(id), full_name text, inbound_email_token text);
        CREATE TABLE resumes (user_id uuid REFERENCES profiles(id) DEFERRABLE INITIALLY DEFERRED, profile_id text, note text, UNIQUE (user_id, profile_id));
        CREATE TABLE transcripts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES profiles(id) DEFERRABLE INITIALLY DEFERRED, university text, program text, content jsonb NOT NULL);
        CREATE TABLE role_models (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES profiles(id) DEFERRABLE INITIALLY DEFERRED, note text);
        ${owned('jobs', "id uuid PRIMARY KEY DEFAULT gen_random_uuid(), resume_id text, FOREIGN KEY (user_id, resume_id) REFERENCES resumes (user_id, profile_id),")}
        ${owned('target_jobs', 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(), role_model_id uuid REFERENCES role_models(id),')}
        ${owned('user_skills')}
        ${owned('daily_usage', 'date date DEFAULT current_date,')}
        ${owned('feedback', 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_id uuid REFERENCES jobs(id),')}
        ${owned('logs', 'id uuid PRIMARY KEY DEFAULT gen_random_uuid(), prompt_text text, response_text text, created_at timestamptz,')}
        CREATE TABLE rd_modeling_feedback (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES profiles(id), note text);
        CREATE TABLE contact_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, email text, company text, message text);
        CREATE TABLE waitlist (email text, source text, metadata jsonb);
        CREATE ROLE authenticated; CREATE ROLE anonymous;
        ${await readFile('supabase/migrations/20261224000000_add_mcp_sign_in.sql', 'utf8')}
        CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    `);
});
afterAll(async () => { await db.close(); });

beforeEach(async () => {
    vi.clearAllMocks();
    await db.exec(`
        DROP TRIGGER IF EXISTS refuse_delete ON profiles;
        TRUNCATE neon_auth."user", neon_auth.verification, contact_messages, waitlist CASCADE;
    `);
    for (const [id, email] of [[ME, 'Me@Example.com'], [OTHER, 'other@example.com']]) {
        await query('INSERT INTO neon_auth."user" VALUES ($1, $2, true)', [id, email]);
        await query('INSERT INTO neon_auth.session ("userId", token) VALUES ($1, $2)', [id, `session-token-${id}`]);
        await query('INSERT INTO neon_auth.account ("userId", password) VALUES ($1, $2)', [id, `password-hash-${id}`]);
        await query('INSERT INTO profiles VALUES ($1, $2, $3)', [id, `name of ${id}`, `inbound-secret-${id}`]);
        await query('INSERT INTO resumes VALUES ($1, $2, $3)', [id, 'primary', `resume of ${id}`]);
        await query('INSERT INTO transcripts (user_id, program, content) VALUES ($1, $2, $3)', [id, 'Planning', JSON.stringify({ note: `transcript of ${id}` })]);
        const [model] = await query('INSERT INTO role_models (user_id, note) VALUES ($1, $2) RETURNING id', [id, `model of ${id}`]);
        const [job] = await query('INSERT INTO jobs (user_id, resume_id, note) VALUES ($1, $2, $3) RETURNING id', [id, 'primary', `job of ${id}`]);
        await query('INSERT INTO target_jobs (user_id, role_model_id) VALUES ($1, $2)', [id, model.id]);
        await query('INSERT INTO feedback (user_id, job_id) VALUES ($1, $2)', [id, job.id]);
        for (const table of ['user_skills', 'daily_usage', 'rd_modeling_feedback']) {
            await query(`INSERT INTO ${table} (user_id, note) VALUES ($1, $2)`, [id, `${table} of ${id}`]);
        }
        await query('INSERT INTO logs (user_id, prompt_text, response_text) VALUES ($1, $2, $3)', [id, `prompt of ${id}`, `response of ${id}`]);
        const [grant] = await query(
            `INSERT INTO mcp_grants (user_id, client_id, resource, redirect_uri, code_hash, code_challenge, code_expires_at)
             VALUES ($1, 'client', 'resource', 'redirect', $2, $3, now()) RETURNING id`, [id, `code-hash-${id}`, `code-challenge-${id}`]);
        await query(`INSERT INTO mcp_tokens (token_hash, grant_id, kind, expires_at) VALUES ($1, $2, 'access', now())`, [`token-hash-${id}`, grant.id]);
        await query('INSERT INTO contact_messages (name, email, message) VALUES ($1, $2, $3)', ['n', email.toLowerCase(), `message of ${id}`]);
        await query('INSERT INTO waitlist (email, source) VALUES ($1, $2)', [email.toUpperCase(), `source of ${id}`]);
    }
});

describe('deleting an account', () => {
    it('removes every row of theirs and nothing of anyone else', async () => {
        const before = await snapshot();
        await deleteAccount(transaction, ME);
        const after = await snapshot();
        for (const [table, rows] of Object.entries(before)) {
            const theirs = rows.filter(row => !new RegExp(`${ME}|me@example\\.com`, 'i').test(row));
            expect(theirs.length, table).toBe(1);
            expect(after[table], table).toEqual(theirs);
        }
    });

    it('removes their sign-in codes and reset tokens, and no one else\'s', async () => {
        const add = (identifier: string, value: string) =>
            query('INSERT INTO neon_auth.verification (identifier, value) VALUES ($1, $2)', [identifier, value]);
        await add('reset-password:abc', ME);
        await add('me@example.COM', '123456');
        await add('email-verification-otp-ME@example.com', '234567');
        await add('reset-password:def', OTHER);
        await add('other@example.com', '345678');
        await add('notme@example.com', '456789');
        await add('email-verification-otp-notme@example.com', '567890');
        await deleteAccount(transaction, ME);
        const left = await query('SELECT identifier FROM neon_auth.verification ORDER BY value', []);
        expect(left.map(r => r.identifier).sort()).toEqual([
            'email-verification-otp-notme@example.com', 'notme@example.com', 'other@example.com', 'reset-password:def',
        ]);
    });

    it('leaves everything when one step fails', async () => {
        await db.exec('CREATE TRIGGER refuse_delete BEFORE DELETE ON profiles FOR EACH ROW EXECUTE FUNCTION refuse()');
        const before = await snapshot();
        await expect(deleteAccount(transaction, ME)).rejects.toThrow('refused');
        expect(await snapshot()).toEqual(before);
    });

    it('leaves email-matched rows when the address is unverified', async () => {
        await query('UPDATE neon_auth."user" SET "emailVerified" = false WHERE id = $1', [ME]);
        const { tables } = await exportAll(ME);
        expect(tables.contact_messages).toEqual([]);
        expect(tables.waitlist).toEqual([]);
        await deleteAccount(transaction, ME);
        for (const table of EMAIL_TABLES) expect(await rowsOf(table), table).toHaveLength(2);
        expect(await rowsOf('profiles')).toHaveLength(1);
    });
});

describe('exporting data', () => {
    it('has every table, only their rows, and no secrets', async () => {
        const { tables } = await exportAll(ME);
        for (const name of ['account', 'profile', ...USER_TABLES, ...EMAIL_TABLES]) expect(tables[name], name).toHaveLength(1);
        const text = JSON.stringify(tables);
        expect(text).toContain(`prompt of ${ME}`);
        expect(text).toContain(`response of ${ME}`);
        expect(text).toContain(`transcript of ${ME}`);
        expect(text).not.toContain(OTHER);
        expect(text).not.toMatch(/inbound-secret|inbound_email_token|session-token|password|token-hash|code-hash|code-challenge/);
    });

    it('returns every log exactly once across byte-bounded pages with equal timestamps', async () => {
        await query(`INSERT INTO logs (user_id, prompt_text, created_at)
            SELECT $1, repeat('x', 1000), '2026-12-01T00:00:00.123456Z' FROM generate_series(1, 450)`, [ME]);
        const expected = (await query('SELECT id FROM logs WHERE user_id = $1', [ME])).map(r => r.id).sort();
        // A small byte limit, then one that needs more than one batch of rows per page.
        for (const [pageBytes, minPages] of [[5_000, 90], [3_000_000, 1]]) {
            const { tables, pages } = await exportAll(ME, pageBytes);
            expect(tables.logs.map(r => r.id).sort()).toEqual(expected);
            expect(pages).toBeGreaterThanOrEqual(minPages);
        }
    });

    it('keeps each page inside the byte limit and still moves past an oversized row', async () => {
        await query(`INSERT INTO logs (user_id, prompt_text) SELECT $1, repeat('x', 1000) FROM generate_series(1, 20)`, [ME]);
        await query(`INSERT INTO logs (user_id, prompt_text) VALUES ($1, repeat('y', 9000))`, [ME]);
        let next: string | null = null;
        let logs = 0;
        do {
            const page = await exportPage(query, ME, parseCursor(next)!, 5_000);
            const rows = Object.values(page.tables).flat();
            if (rows.length > 1) expect(JSON.stringify(rows).length).toBeLessThanOrEqual(5_100);
            logs += page.tables.logs?.length ?? 0;
            next = page.next;
        } while (next);
        expect(logs).toBe(22);
    });
});

describe('api/account', () => {
    const call = async (method: string, body?: unknown, url = 'https://app.test/api/account') =>
        account.fetch(new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }));

    beforeEach(() => {
        auth.verifyUser.mockResolvedValue(ME);
        driver.query.mockImplementation((text: string, params: unknown[]) => ({ text, params }));
        driver.transaction.mockResolvedValue([]);
    });

    it('answers 401 without a valid token and touches nothing', async () => {
        auth.verifyUser.mockRejectedValue(new auth.AuthError('Missing Authorization header'));
        expect((await call('GET')).status).toBe(401);
        expect((await call('DELETE', { confirm: 'DELETE' })).status).toBe(401);
        expect(driver.query).not.toHaveBeenCalled();
        expect(driver.transaction).not.toHaveBeenCalled();
    });

    it('deletes nothing without the exact confirmation', async () => {
        for (const body of [undefined, null, {}, { confirm: 'delete' }, { confirm: true }]) {
            expect((await call('DELETE', body)).status).toBe(400);
        }
        expect(driver.query).not.toHaveBeenCalled();
        expect(driver.transaction).not.toHaveBeenCalled();
    });

    it('deletes in one transaction, using only the id from the token', async () => {
        const res = await call('DELETE', { confirm: 'DELETE', userId: OTHER }, `https://app.test/api/account?userId=${OTHER}`);
        expect(res.status).toBe(200);
        expect(driver.transaction).toHaveBeenCalledTimes(1);
        for (const [, params] of driver.query.mock.calls) expect(params).toEqual([ME]);
    });

    it('reports a failure without logging what the database said', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        driver.transaction.mockRejectedValue(Object.assign(new Error('Key (email)=(me@example.com)'), { code: '23503' }));
        expect((await call('DELETE', { confirm: 'DELETE' })).status).toBe(500);
        expect(JSON.stringify(log.mock.calls)).not.toContain('example.com');
        log.mockRestore();
    });

    it('rejects a cursor it did not make', async () => {
        expect((await call('GET', undefined, 'https://app.test/api/account?cursor=nonsense')).status).toBe(400);
        expect(driver.query).not.toHaveBeenCalled();
    });
});
