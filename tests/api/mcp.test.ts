import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTools } from '../../mcp/tools';
import { buildMcp } from '../../scripts/build-mcp.mjs';

// Nothing here may reach a real database: the driver is replaced outright.
const driver = vi.hoisted(() => ({ query: vi.fn() }));
const auth = vi.hoisted(() => ({ AuthError: class extends Error {}, verifyUser: vi.fn() }));
vi.mock('@neondatabase/serverless', () => ({ neon: () => driver }));
vi.mock('../../api/_lib/verifyAuth.js', () => auth);

const ROOT = path.resolve(__dirname, '../..');
const SITE = 'https://app.test';
const MCP = `${SITE}/api/mcp`;
const CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const HIDDEN = 'HIDDEN-DETAIL';

let db: PGlite;
let functions: Record<string, { fetch: (req: Request) => Promise<Response> }>;
let rewrites: { source: string; destination: string }[];

/** Sends a request to the function vercel.json picks for it. Anything else gets the app's page. */
const site = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    expect(url.origin).toBe(SITE);
    if (!functions[url.pathname]) {
        const match = rewrites.find(({ source }) => new RegExp(`^${source}$`).test(url.pathname))!;
        const target = new URL(match.destination, SITE);
        if (!functions[target.pathname]) return new Response('<!DOCTYPE html>', { headers: { 'Content-Type': 'text/html' } });
        url.pathname = target.pathname;
        for (const [key, value] of target.searchParams) url.searchParams.set(key, value);
    }
    return functions[url.pathname].fetch(new Request(url, init));
};

const verifier = randomBytes(32).toString('base64url');
const challengeOf = (value: string) => createHash('sha256').update(value).digest('base64url');
const ask = (changes: Record<string, string | null> = {}) => {
    const request = new URLSearchParams({
        response_type: 'code', client_id: CLIENT_ID, redirect_uri: CALLBACK, state: 'a state&more',
        code_challenge: challengeOf(verifier), code_challenge_method: 'S256', resource: MCP, scope: 'navigator',
    });
    for (const [key, value] of Object.entries(changes)) {
        if (value === null) request.delete(key);
        else request.set(key, value);
    }
    return `?${request}`;
};
const approve = async (request: unknown, decision?: unknown, headers: Record<string, string> = {}) => {
    const res = await site(`${SITE}/oauth/approve`, {
        method: 'POST', headers: { Origin: SITE, Authorization: 'Bearer session', 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ request, decision }),
    });
    return { status: res.status, body: await res.json() };
};
const getCode = async () => new URL((await approve(ask(), 'allow')).body.redirect).searchParams.get('code')!;
const token = async (values: Record<string, string>, endpoint = 'token') => {
    const res = await site(`${SITE}/oauth/${endpoint}`, { method: 'POST', body: new URLSearchParams({ client_id: CLIENT_ID, ...values }) });
    return { status: res.status, body: await res.json() };
};
const redeem = (code: string, changes: Record<string, string> = {}) =>
    token({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, code_verifier: verifier, resource: MCP, ...changes });
const refresh = (refreshToken: string, changes: Record<string, string> = {}) =>
    token({ grant_type: 'refresh_token', refresh_token: refreshToken, resource: MCP, ...changes });
const signIn = async (): Promise<OAuthTokens> => {
    const { status, body } = await redeem(await getCode());
    expect(status).toBe(200);
    return body;
};
const rpc = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
const callMcp = (accessToken?: string, body: object = rpc('tools/list'), init: RequestInit = {}) => site(MCP, {
    method: 'POST', body: JSON.stringify(body), ...init,
    headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...init.headers as Record<string, string>,
    },
});
const works = async (accessToken: string) => (await callMcp(accessToken)).status === 200;

/** Claude's side of signing in, as the MCP SDK does it. The user's part happens in `visit`. */
const createProvider = (visit: (url: URL) => void) => {
    let tokens: OAuthTokens | undefined;
    let client: OAuthClientInformationMixed | undefined;
    let saved = '';
    return {
        clientMetadataUrl: CLIENT_ID,
        redirectUrl: CALLBACK,
        clientMetadata: { client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
        state: () => 'claude-state',
        clientInformation: () => client,
        saveClientInformation: value => { client = value; },
        tokens: () => tokens,
        saveTokens: value => { tokens = value; },
        redirectToAuthorization: visit,
        saveCodeVerifier: value => { saved = value; },
        codeVerifier: () => saved,
    } satisfies OAuthClientProvider;
};

beforeAll(async () => {
    await buildMcp();
    functions = {
        '/api/mcp': (await import('../../api/mcp')).default,
        '/api/oauth': (await import('../../api/oauth')).default,
    };
    ({ rewrites } = JSON.parse(await readFile(path.join(ROOT, 'vercel.json'), 'utf8')));
    db = new PGlite();
    await db.exec(`
        CREATE ROLE authenticated; CREATE ROLE anonymous;
        ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO authenticated;
        CREATE TABLE profiles (id uuid PRIMARY KEY, full_name text, cover_letter_preferences text, journey text, is_admin boolean DEFAULT false);
        CREATE TABLE resumes (user_id uuid, profile_id text, content jsonb, UNIQUE (user_id, profile_id));
        CREATE TABLE contact_messages (name text, email text, company text, message text, created_at timestamptz DEFAULT now());
    `);
    await db.exec(await readFile(path.join(ROOT, 'supabase/migrations/20261224000000_add_mcp_sign_in.sql'), 'utf8'));
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
    vi.unstubAllEnvs();
    vi.stubEnv('MCP_PUBLIC_URL', MCP);
    vi.stubEnv('NEON_DATABASE_URL', 'postgresql://made-up');
    vi.stubEnv('NEON_AUTH_BASE_URL', 'https://auth.test');
    vi.stubEnv('NOTION_TOKEN', '');
    auth.verifyUser.mockReset().mockResolvedValue(ME);
    driver.query.mockReset().mockImplementation(async (text: string, params: unknown[]) => (await db.query(text, params)).rows);
    await db.exec('DELETE FROM mcp_grants; DELETE FROM contact_messages; DELETE FROM resumes; DELETE FROM profiles;');
    await db.query('INSERT INTO profiles (id, full_name, is_admin) VALUES ($1, $2, true), ($3, $4, false)', [ME, 'Sam Lee', OTHER, 'Someone Else']);
    await db.query('INSERT INTO resumes VALUES ($1, $2, $3)', [ME, 'primary', JSON.stringify({ id: 'primary', name: 'Resume', blocks: [] })]);
    await db.query('INSERT INTO contact_messages (name, email, message) VALUES ($1, $2, $3)', ['Visitor', 'visitor@example.com', 'Hello']);
});

describe('connecting', () => {
    it('lets a real MCP client sign in, list the tools, use them and refresh', async () => {
        let asked: URL | undefined;
        const provider = createProvider(url => { asked = url; });
        const connect = () => new StreamableHTTPClientTransport(new URL(MCP), { authProvider: provider, fetch: site });
        const newClient = () => new Client({ name: 'test', version: '1' });

        const first = connect();
        await expect(newClient().connect(first)).rejects.toThrow(UnauthorizedError);
        expect(asked!.origin + asked!.pathname).toBe(`${SITE}/oauth/authorize`);
        expect(Object.fromEntries(asked!.searchParams)).toMatchObject({ client_id: CLIENT_ID, redirect_uri: CALLBACK, resource: MCP, code_challenge_method: 'S256', state: 'claude-state' });

        // What the consent page does.
        expect((await approve(asked!.search)).body).toEqual({ client: 'Claude', redirectUri: CALLBACK });
        const back = new URL((await approve(asked!.search, 'allow')).body.redirect);
        expect(back.origin + back.pathname).toBe(CALLBACK);
        expect(back.searchParams.get('state')).toBe('claude-state');
        expect(back.searchParams.get('iss')).toBe(SITE);
        await first.finishAuth(back.searchParams.get('code')!);

        const client = newClient();
        await client.connect(connect());
        const names = (await client.listTools()).tools.map(tool => tool.name).sort();
        const all = Object.keys(createTools(async () => [], async () => [])).sort();
        expect(all).toContain('save_application_pdfs');
        expect(names).toEqual(all.filter(name => name !== 'save_application_pdfs'));
        expect((await client.listPrompts()).prompts.map(prompt => prompt.name)).toEqual(['interview']);

        await client.callTool({ name: 'save_writing_preferences', arguments: { preferences: 'Short letters' } });
        expect((await db.query('SELECT cover_letter_preferences AS saved FROM profiles WHERE id = $1', [ME])).rows).toEqual([{ saved: 'Short letters' }]);

        // Once the access token runs out, the client gets a new one by itself.
        const before = provider.tokens()!;
        await db.exec("UPDATE mcp_tokens SET expires_at = now() - interval '1 second' WHERE kind = 'access'");
        expect(JSON.stringify(await client.callTool({ name: 'list_contact_messages', arguments: {} }))).toContain('visitor@example.com');
        expect(provider.tokens()!.refresh_token).not.toBe(before.refresh_token);
        await client.close();
    });

    it('says where to sign in, and what it supports', async () => {
        const res = await callMcp();
        expect(res.status).toBe(401);
        const metadataUrl = /resource_metadata="([^"]+)"/.exec(res.headers.get('WWW-Authenticate')!)![1];
        expect(metadataUrl).toBe(`${SITE}/.well-known/oauth-protected-resource/api/mcp`);
        const resource = await (await site(metadataUrl)).json();
        expect(resource).toMatchObject({ resource: MCP, authorization_servers: [SITE] });
        const server = await (await site(`${SITE}/.well-known/oauth-authorization-server`)).json();
        expect(server).toMatchObject({ issuer: SITE, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true });
        expect(server.registration_endpoint).toBeUndefined();
        expect((await site(`${SITE}/.well-known/openid-configuration`)).status).toBe(404);
        // The app itself still answers everything else, the consent page included.
        for (const page of ['/', '/jobs', '/oauth/authorize?client_id=x']) expect((await site(SITE + page)).headers.get('Content-Type')).toBe('text/html');
    });

    it('goes back to Claude without a code when the user cancels', async () => {
        const { redirect } = (await approve(ask(), 'deny')).body;
        expect(redirect).toBe(`${CALLBACK}?error=access_denied&state=a+state%26more&iss=${encodeURIComponent(SITE)}`);
        expect((await db.query('SELECT 1 FROM mcp_grants')).rows).toEqual([]);
    });
});

describe('approving', () => {
    it('grants nothing until the user allows it', async () => {
        expect((await approve(ask())).body).toEqual({ client: 'Claude', redirectUri: CALLBACK });
        expect((await approve(ask(), 'yes')).status).toBe(400);
        expect((await db.query('SELECT 1 FROM mcp_grants')).rows).toEqual([]);
    });

    it('never sends the browser to an address or app that is not Claude', async () => {
        for (const request of [
            ask({ redirect_uri: 'https://evil.test/callback' }), ask({ redirect_uri: `${CALLBACK}/` }), ask({ redirect_uri: `${CALLBACK}?x=1` }),
            ask({ redirect_uri: null }), ask({ client_id: 'https://evil.test/client.json' }), ask({ client_id: null }),
            `${ask()}&redirect_uri=https://evil.test`, '', undefined, 5,
        ]) {
            expect(await approve(request, 'allow'), String(request)).toEqual({ status: 400, body: { error: 'invalid_request' } });
        }
    });

    it('refuses a request without PKCE S256 or for another server', async () => {
        for (const [changes, error] of [
            [{ code_challenge: null }, 'invalid_request'], [{ code_challenge_method: 'plain' }, 'invalid_request'],
            [{ code_challenge_method: null }, 'invalid_request'], [{ response_type: 'token' }, 'unsupported_response_type'],
            [{ resource: 'https://other.test/mcp' }, 'invalid_target'],
        ] as const) {
            const { redirect } = (await approve(ask(changes), 'allow')).body;
            expect(redirect.startsWith(`${CALLBACK}?error=${error}&`)).toBe(true);
        }
        expect((await db.query('SELECT 1 FROM mcp_grants')).rows).toEqual([]);
    });

    it('refuses other sites, signed-out visitors and other Navigator users', async () => {
        for (const origin of ['https://evil.test', 'https://preview.vercel.app', 'null', '']) {
            expect((await approve(ask(), 'allow', { Origin: origin })).status).toBe(403);
        }
        auth.verifyUser.mockResolvedValue(OTHER);
        expect(await approve(ask())).toEqual({ status: 403, body: { error: 'not_allowed' } });
        expect(await approve(ask(), 'allow')).toEqual({ status: 403, body: { error: 'not_allowed' } });
        auth.verifyUser.mockRejectedValue(new auth.AuthError('expired'));
        expect((await approve(ask(), 'allow')).status).toBe(401);
        expect((await db.query('SELECT 1 FROM mcp_grants')).rows).toEqual([]);
    });
});

describe('swapping a code for tokens', () => {
    it('works once, and a second try ends the connection', async () => {
        const code = await getCode();
        const first = await redeem(code);
        expect(first.body).toMatchObject({ token_type: 'Bearer', expires_in: 1800, scope: 'navigator' });
        expect(await works(first.body.access_token)).toBe(true);
        expect(await redeem(code)).toEqual({ status: 400, body: { error: 'invalid_grant' } });
        expect(await works(first.body.access_token)).toBe(false);
        expect((await refresh(first.body.refresh_token)).status).toBe(400);
    });

    it("doesn't need the return address or server repeated", async () => {
        const { status } = await token({ grant_type: 'authorization_code', code: await getCode(), code_verifier: verifier });
        expect(status).toBe(200);
    });

    it('hands out at most one pair when two tries arrive together', async () => {
        const code = await getCode();
        const results = await Promise.all([redeem(code), redeem(code)]);
        expect(results.filter(result => result.status === 200).length).toBeLessThanOrEqual(1);
        expect((await db.query("SELECT 1 FROM mcp_tokens WHERE kind = 'access'")).rows.length).toBeLessThanOrEqual(1);
    });

    it('refuses a wrong verifier, and the code is gone after that', async () => {
        const code = await getCode();
        expect(await redeem(code, { code_verifier: 'x'.repeat(43) })).toEqual({ status: 400, body: { error: 'invalid_grant' } });
        expect((await redeem(code)).status).toBe(400);
    });

    it('refuses an expired code, a made-up one, and any other address, app or server', async () => {
        const code = await getCode();
        expect((await redeem(code, { redirect_uri: 'https://evil.test' })).body.error).toBe('invalid_grant');
        expect((await redeem(code, { client_id: 'https://evil.test/client.json' })).body.error).toBe('invalid_client');
        expect((await redeem(code, { resource: 'https://other.test/mcp' })).body.error).toBe('invalid_target');
        expect((await redeem('made-up')).body.error).toBe('invalid_grant');
        expect((await token({ grant_type: 'password' })).body.error).toBe('unsupported_grant_type');
        await db.exec("UPDATE mcp_grants SET code_expires_at = now() - interval '1 second'");
        expect((await redeem(code)).body.error).toBe('invalid_grant');
    });

    it('refuses when the user stopped being the only admin', async () => {
        const code = await getCode();
        await db.query('UPDATE profiles SET is_admin = true WHERE id = $1', [OTHER]);
        expect((await redeem(code)).status).toBe(400);
    });
});

describe('refreshing', () => {
    it('gives a new pair each time, and an old one ends the connection', async () => {
        const first = await signIn();
        const second = (await refresh(first.refresh_token!)).body;
        expect(await works(second.access_token)).toBe(true);
        await db.exec("UPDATE mcp_tokens SET used_at = used_at - interval '1 minute'");
        expect(await refresh(first.refresh_token!)).toEqual({ status: 400, body: { error: 'invalid_grant' } });
        expect(await works(second.access_token)).toBe(false);
        expect((await refresh(second.refresh_token)).status).toBe(400);
    });

    it('refuses the second of two at the same moment without ending the connection', async () => {
        const first = await signIn();
        const results = await Promise.all([refresh(first.refresh_token!), refresh(first.refresh_token!)]);
        expect(results.map(result => result.status).sort()).toEqual([200, 400]);
        expect(await works(results.find(result => result.status === 200)!.body.access_token)).toBe(true);
    });

    it('refuses an expired token, an access token, and another app or server', async () => {
        const tokens = await signIn();
        expect((await refresh(tokens.access_token)).body.error).toBe('invalid_grant');
        expect((await refresh(tokens.refresh_token!, { client_id: 'other' })).body.error).toBe('invalid_client');
        expect((await refresh(tokens.refresh_token!, { resource: 'https://other.test/mcp' })).body.error).toBe('invalid_target');
        await db.exec("UPDATE mcp_tokens SET expires_at = now() - interval '1 second'");
        expect((await refresh(tokens.refresh_token!)).body.error).toBe('invalid_grant');
    });
});

describe('using the tools', () => {
    it('refuses every request without a good token, before anything runs', async () => {
        const tokens = await signIn();
        const refused = async (value?: string) => {
            for (const body of [rpc('initialize'), rpc('tools/list'), rpc('tools/call', { name: 'list_contact_messages', arguments: {} })]) {
                const res = await callMcp(value, body);
                expect(res.status).toBe(401);
                expect(await res.json()).toEqual({ error: 'invalid_token' });
            }
        };
        await refused();
        await refused('made-up');
        await refused(tokens.refresh_token);
        // The app's own session tokens are for the app only.
        await refused('eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxIn0.c2ln');

        await db.exec("UPDATE mcp_grants SET resource = 'https://other.test/mcp'");
        await refused(tokens.access_token);
        await db.query('UPDATE mcp_grants SET resource = $1', [MCP]);
        expect(await works(tokens.access_token)).toBe(true);
        await db.exec("UPDATE mcp_tokens SET expires_at = now() - interval '1 second'");
        await refused(tokens.access_token);
    });

    it("refuses another user's token, and the owner's once they aren't the only admin", async () => {
        const tokens = await signIn();
        await db.query('UPDATE mcp_grants SET user_id = $1', [OTHER]);
        expect(await works(tokens.access_token)).toBe(false);
        await db.query('UPDATE mcp_grants SET user_id = $1', [ME]);
        await db.query('UPDATE profiles SET is_admin = true WHERE id = $1', [OTHER]);
        expect(await works(tokens.access_token)).toBe(false);
        await db.query('UPDATE profiles SET is_admin = (id = $1)', [OTHER]);
        expect(await works(tokens.access_token)).toBe(false);
    });

    it('ties the tools themselves to the signed-in user', async () => {
        const query = async (text: string, params?: unknown[]) => (await db.query<Record<string, unknown>>(text, params)).rows;
        const run = (user: string) => createTools(query, async () => [], undefined, user).save_writing_preferences.run({ preferences: 'Short' });
        await expect(run(OTHER)).rejects.toThrow('no access');
        await expect(run(ME)).resolves.toBeDefined();
    });

    it('refuses other sites and other methods', async () => {
        const { access_token } = await signIn();
        expect((await callMcp(access_token, rpc('tools/list'), { headers: { Origin: 'https://evil.test' } })).status).toBe(403);
        for (const method of ['GET', 'DELETE']) expect((await callMcp(access_token, undefined, { method, body: undefined })).status).toBe(405);
    });

    it('keeps database details out of answers and logs', async () => {
        const { access_token } = await signIn();
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const working = driver.query.getMockImplementation()!;
        const failure = Object.assign(new Error(`relation ${HIDDEN}`), { code: 'XX000', detail: HIDDEN });
        driver.query.mockImplementation((text: string, params: unknown[]) => text.includes('contact_messages') ? Promise.reject(failure) : working(text, params));
        const answer = await (await callMcp(access_token, rpc('tools/call', { name: 'list_contact_messages', arguments: {} }))).text();
        expect(answer).toContain('"isError":true');
        driver.query.mockRejectedValue(failure);
        const down = await callMcp(access_token);
        expect(down.status).toBe(503);
        const others = await Promise.all([refresh('x'), redeem('x'), approve(ask(), 'allow'), token({ token: 'x' }, 'revoke')]);
        expect(others.map(result => result.status)).toEqual([503, 503, 503, 503]);
        expect(answer + await down.text() + JSON.stringify(others) + JSON.stringify(log.mock.calls)).not.toContain(HIDDEN);
        log.mockRestore();
    });
});

describe('cutting off access', () => {
    it('ends the connection with either token, and says the same for an unknown one', async () => {
        for (const kind of ['access_token', 'refresh_token'] as const) {
            const tokens = await signIn();
            expect(await token({ token: 'made-up' }, 'revoke')).toEqual({ status: 200, body: {} });
            expect(await works(tokens.access_token)).toBe(true);
            expect(await token({ token: tokens[kind]! }, 'revoke')).toEqual({ status: 200, body: {} });
            expect(await works(tokens.access_token)).toBe(false);
            expect((await refresh(tokens.refresh_token!)).status).toBe(400);
        }
    });

    it('ends all of them with the statement in the README', async () => {
        const [first, second] = [await signIn(), await signIn()];
        const readme = await readFile(path.join(ROOT, 'mcp/README.md'), 'utf8');
        await db.exec(/UPDATE public\.mcp_grants[^;]+;/.exec(readme)![0]);
        for (const tokens of [first, second]) {
            expect(await works(tokens.access_token)).toBe(false);
            expect((await refresh(tokens.refresh_token!)).status).toBe(400);
        }
    });

    it('is off without its settings', async () => {
        const tokens = await signIn();
        const everything = async () => [
            await callMcp(tokens.access_token), await site(`${SITE}/.well-known/oauth-protected-resource`), await site(`${SITE}/.well-known/oauth-authorization-server`),
            await approve(ask(), 'allow'), await refresh(tokens.refresh_token!), await token({ token: 'x' }, 'revoke'),
        ].map(res => res.status);
        for (const [name, value] of [
            ['MCP_PUBLIC_URL', ''], ['MCP_PUBLIC_URL', 'nonsense'], ['MCP_PUBLIC_URL', 'http://app.test/api/mcp'], ['MCP_PUBLIC_URL', `${SITE}/`],
            ['NEON_DATABASE_URL', ''], ['NEON_AUTH_BASE_URL', ''],
        ]) {
            const before = process.env[name]!;
            vi.stubEnv(name, value);
            expect(await everything(), `${name}=${value}`).toEqual([404, 404, 404, 404, 404, 404]);
            vi.stubEnv(name, before);
        }
        expect(await works(tokens.access_token)).toBe(true);
    });
});

describe('what is stored', () => {
    it('never has a code or token in it', async () => {
        const code = await getCode();
        const tokens = (await redeem(code)).body;
        const stored = JSON.stringify([(await db.query('SELECT * FROM mcp_grants')).rows, (await db.query('SELECT * FROM mcp_tokens')).rows]);
        for (const secret of [code, tokens.access_token, tokens.refresh_token]) expect(stored).not.toContain(secret);
        expect(stored).toContain(createHash('sha256').update(tokens.access_token).digest('hex'));
    });

    it("can't be read or changed by signed-in browser users", async () => {
        await signIn();
        for (const role of ['authenticated', 'anonymous']) {
            for (const statement of ['SELECT * FROM mcp_grants', 'SELECT * FROM mcp_tokens', 'DELETE FROM mcp_grants', 'UPDATE mcp_tokens SET used_at = NULL']) {
                await db.exec(`SET ROLE ${role}`);
                await expect(db.query(statement)).rejects.toThrow('permission denied');
                await db.exec('RESET ROLE');
            }
        }
    });

    it('is cleared out once expired', async () => {
        await signIn();
        await getCode();
        await db.exec("UPDATE mcp_grants SET code_expires_at = now() - interval '2 days'; UPDATE mcp_tokens SET expires_at = now() - interval '2 days'");
        await getCode();
        expect((await db.query('SELECT 1 FROM mcp_tokens')).rows).toEqual([]);
        expect((await db.query('SELECT 1 FROM mcp_grants')).rows).toHaveLength(1);
    });
});

it('leaves the server on this Mac with every tool', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({
        command: path.join(ROOT, 'node_modules/.bin/tsx'), args: [path.join(ROOT, 'mcp/server.ts')],
        // Listing the tools never uses the database.
        env: { PATH: process.env.PATH!, NEON_DATABASE_URL: 'postgresql://user:password@localhost.invalid/none' },
        stderr: 'ignore',
    }));
    try {
        const names = (await client.listTools()).tools.map(tool => tool.name).sort();
        expect(names).toEqual(Object.keys(createTools(async () => [], async () => [])).sort());
        expect(names).toContain('save_application_pdfs');
    } finally {
        await client.close();
    }
}, 60_000);
