import { neon } from '@neondatabase/serverless';
import { handleMcpRequest } from './_mcp/online.js';
import type { Query } from './_lib/accountData.js';
import { CLIENT, findTokenUser, mcpConfig, SCOPE } from './_lib/mcpAuth.js';

// The MCP server for Claude on the web and phone. Off unless MCP_PUBLIC_URL is set (see mcp/README.md).
// Every request needs an access token from api/oauth.ts. A Navigator session token is not one.

const reply = (body: object, status: number, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {
    headers: { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    status,
});

async function handler(req: Request): Promise<Response> {
    const config = mcpConfig(process.env);
    if (!config) return reply({ error: 'not_found' }, 404);

    // Claude's servers send no Origin. A browser does, and no other site has a reason to call this.
    const origin = req.headers.get('Origin');
    if (origin !== null && origin !== config.issuer && origin !== new URL(CLIENT.redirectUri).origin) return reply({ error: 'forbidden' }, 403);

    try {
        const sql = neon(process.env.NEON_DATABASE_URL!);
        const query: Query = async (text, params) => await sql.query(text, params) as Record<string, unknown>[];

        const [, token] = /^Bearer +([\w-]+)$/i.exec(req.headers.get('Authorization') ?? '') ?? [];
        const userId = token ? await findTokenUser(query, config, token) : null;
        if (!userId) {
            const problem = req.headers.has('Authorization') ? 'error="invalid_token", ' : '';
            return reply({ error: 'invalid_token' }, 401, {
                'WWW-Authenticate': `Bearer ${problem}resource_metadata="${config.metadataUrl}", scope="${SCOPE}"`,
            });
        }

        // Answers come back on the request itself, so there is no stream to open and no session to end.
        if (req.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });

        const response = await handleMcpRequest(req, { query: (text, params = []) => query(text, params), userId, env: process.env });
        response.headers.set('Cache-Control', 'no-store');
        return response;
    } catch (error) {
        // Database messages can quote row values, so only the error code is logged.
        console.error('Online MCP error:', (error as { code?: string }).code ?? (error as Error).name);
        return reply({ error: 'temporarily_unavailable' }, 503);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
