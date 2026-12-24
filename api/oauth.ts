import { neon } from '@neondatabase/serverless';
import type { Query } from './_lib/accountData.js';
import { ACCESS_SECONDS, checkOwner, CLIENT, createCode, deleteExpired, mcpConfig, redeemCode, refreshTokens, revokeToken, SCOPE, type McpConfig, type Tokens } from './_lib/mcpAuth.js';
import { AuthError, verifyUser } from './_lib/verifyAuth.js';

// Lets Claude connect to the online MCP server (api/mcp.ts) once the owner approves it in Navigator.
// OAuth 2.1 for one known app. Off unless MCP_PUBLIC_URL is set. vercel.json sends these here:
//   /.well-known/...    where to find everything
//   /oauth/approve      called by the consent page (ConnectPage.tsx), with the user's Navigator session
//   /oauth/token        called by Claude: swaps a code or a refresh token for new tokens
//   /oauth/revoke       called by Claude: ends the connection a token belongs to

const MAX_BODY = 10_000;

const reply = (body: object, status = 200) => new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache' },
    status,
});

/** Null when something is sent twice, so two readers can't pick different values. */
const readOnce = (text: string): Map<string, string> | null => {
    const values = new Map<string, string>();
    for (const [key, value] of new URLSearchParams(text)) {
        if (values.has(key)) return null;
        values.set(key, value);
    }
    return values;
};

const readForm = async (req: Request): Promise<Map<string, string> | null> => {
    if (!/^application\/x-www-form-urlencoded *(;|$)/i.test(req.headers.get('Content-Type') ?? '')) return null;
    const text = await req.text();
    return text.length > MAX_BODY ? null : readOnce(text);
};

const describeResource = (config: McpConfig) => reply({
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Navigator',
});

const describeServer = ({ issuer }: McpConfig) => reply({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
});

/**
 * The consent page sends the query it was opened with. Without a `decision` this only says what to show;
 * nothing is granted until the page sends 'allow', which it does when the button is pressed.
 * Needs the session token in a header, which another site can't read or make a browser send.
 */
async function approve(req: Request, config: McpConfig, query: Query): Promise<Response> {
    if (req.headers.get('Origin') !== config.issuer) return reply({ error: 'forbidden' }, 403);
    const userId = await verifyUser(req.headers.get('Authorization'));
    const text = await req.text();
    let body: { request?: unknown; decision?: unknown } | null = null;
    try {
        if (text.length <= MAX_BODY) body = JSON.parse(text);
    } catch { /* Handled below. */ }
    if (!await checkOwner(query, userId)) return reply({ error: 'not_allowed' }, 403);

    // Until the app and its return address are known to be right, never send the browser anywhere.
    const request = typeof body?.request === 'string' ? readOnce(body.request) : null;
    if (!request || request.get('client_id') !== CLIENT.id || request.get('redirect_uri') !== CLIENT.redirectUri) {
        return reply({ error: 'invalid_request' }, 400);
    }
    const sendBack = (values: Record<string, string>) => {
        const url = new URL(CLIENT.redirectUri);
        const state = request.get('state');
        for (const [key, value] of Object.entries({ ...values, ...(state === undefined ? {} : { state }), iss: config.issuer })) url.searchParams.set(key, value);
        return reply({ redirect: url.href });
    };

    const challenge = request.get('code_challenge') ?? '';
    if (request.get('response_type') !== 'code') return sendBack({ error: 'unsupported_response_type' });
    if (request.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) return sendBack({ error: 'invalid_request' });
    // There is only one thing to connect to. Naming another is refused; naming none means this one.
    if ((request.get('resource') ?? config.resource) !== config.resource) return sendBack({ error: 'invalid_target' });

    if (body?.decision === undefined) return reply({ client: CLIENT.name, redirectUri: CLIENT.redirectUri });
    if (body.decision === 'deny') return sendBack({ error: 'access_denied' });
    if (body.decision !== 'allow') return reply({ error: 'invalid_request' }, 400);

    await deleteExpired(query);
    const code = await createCode(query, config, userId, challenge);
    return code ? sendBack({ code }) : reply({ error: 'not_allowed' }, 403);
}

const sendTokens = (tokens: Tokens | null) => tokens
    ? reply({ access_token: tokens.access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: tokens.refresh, scope: SCOPE })
    : reply({ error: 'invalid_grant' }, 400);

async function issueTokens(req: Request, config: McpConfig, query: Query): Promise<Response> {
    const form = await readForm(req);
    if (!form) return reply({ error: 'invalid_request' }, 400);
    if (form.get('client_id') !== CLIENT.id) return reply({ error: 'invalid_client' }, 401);
    // Tokens only ever work for the one resource, so leaving it out changes nothing.
    if ((form.get('resource') ?? config.resource) !== config.resource) return reply({ error: 'invalid_target' }, 400);

    if (form.get('grant_type') === 'authorization_code') {
        const [code, verifier] = [form.get('code'), form.get('code_verifier')];
        if (!code || !verifier || !/^[\w.~-]{43,128}$/.test(verifier)) return reply({ error: 'invalid_request' }, 400);
        // OAuth 2.1 no longer sends this here, but a wrong one is still a sign of trouble.
        if ((form.get('redirect_uri') ?? CLIENT.redirectUri) !== CLIENT.redirectUri) return reply({ error: 'invalid_grant' }, 400);
        return sendTokens(await redeemCode(query, config, code, verifier));
    }
    if (form.get('grant_type') === 'refresh_token') {
        const token = form.get('refresh_token');
        if (!token) return reply({ error: 'invalid_request' }, 400);
        const tokens = await refreshTokens(query, config, token);
        // The new tokens are already saved, so a failed tidy-up must not keep them from Claude.
        if (tokens) await deleteExpired(query).catch(() => {});
        return sendTokens(tokens);
    }
    return reply({ error: 'unsupported_grant_type' }, 400);
}

async function revoke(req: Request, query: Query): Promise<Response> {
    const token = (await readForm(req))?.get('token');
    if (!token) return reply({ error: 'invalid_request' }, 400);
    await revokeToken(query, token);
    // The same answer for a token that doesn't exist, as the standard asks.
    return reply({});
}

const ENDPOINTS = {
    resource: /^\/\.well-known\/oauth-protected-resource(\/api\/mcp)?$/,
    server: /^\/\.well-known\/oauth-authorization-server$/,
    approve: /^\/oauth\/approve$/,
    token: /^\/oauth\/token$/,
    revoke: /^\/oauth\/revoke$/,
};

/** By the address that was asked for or, if a rewrite replaced it, the name the rewrite adds. */
const endpointOf = ({ pathname, searchParams }: URL): keyof typeof ENDPOINTS | undefined => {
    const names = Object.keys(ENDPOINTS) as (keyof typeof ENDPOINTS)[];
    return names.find(name => ENDPOINTS[name].test(pathname))
        ?? (pathname === '/api/oauth' ? names.find(name => name === searchParams.get('endpoint')) : undefined);
};

async function handler(req: Request): Promise<Response> {
    const config = mcpConfig(process.env);
    if (!config) return reply({ error: 'not_found' }, 404);

    const endpoint = endpointOf(new URL(req.url));
    if (!endpoint) return reply({ error: 'not_found' }, 404);
    if (req.method !== (endpoint === 'resource' || endpoint === 'server' ? 'GET' : 'POST')) return reply({ error: 'method_not_allowed' }, 405);
    if (endpoint === 'resource') return describeResource(config);
    if (endpoint === 'server') return describeServer(config);

    try {
        const sql = neon(process.env.NEON_DATABASE_URL!);
        const query: Query = async (text, params) => await sql.query(text, params) as Record<string, unknown>[];
        if (endpoint === 'approve') return await approve(req, config, query);
        if (endpoint === 'token') return await issueTokens(req, config, query);
        return await revoke(req, query);
    } catch (error) {
        if (error instanceof AuthError) return reply({ error: 'sign_in' }, 401);
        // Database messages can quote row values, so only the error code is logged.
        console.error('Sign-in for Claude failed:', (error as { code?: string }).code ?? (error as Error).name);
        return reply({ error: 'temporarily_unavailable' }, 503);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
