// Sign-in for the online MCP server: which app may connect, and the codes and tokens it gets.
// Shared by api/oauth.ts, which hands them out, and api/mcp.ts, which checks them.
// Codes and tokens are random, so a plain hash is enough to store them and look them up by.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Query } from './accountData.js';

const MCP_PATH = '/api/mcp';
export const SCOPE = 'navigator';

const CODE_SECONDS = 120;
export const ACCESS_SECONDS = 30 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
/** Two refreshes at the same moment are a race, not a copied token. The second is refused either way. */
const RACE_SECONDS = 10;

/**
 * The only app that can connect. Claude identifies itself with the address of a public document it hosts
 * (a Client ID Metadata Document). Its contents are written here instead of fetched, so no one can
 * register another app or send a code anywhere else. If Claude's document changes, update this.
 */
export const CLIENT = {
    id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    name: 'Claude',
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
} as const;

export interface McpConfig {
    /** Address of the MCP server, and the only audience its tokens are for. */
    resource: string;
    /** The site's origin, which is also the name of the sign-in server. */
    issuer: string;
    metadataUrl: string;
}

/** Null keeps every endpoint off. Never guessed from the request, whose host the caller controls. */
export const mcpConfig = (env: Record<string, string | undefined>): McpConfig | null => {
    const value = env.MCP_PUBLIC_URL?.trim();
    if (!value || !env.NEON_DATABASE_URL || !env.NEON_AUTH_BASE_URL) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
    if (!secure || value !== `${url.origin}${MCP_PATH}`) return null;
    return { resource: value, issuer: url.origin, metadataUrl: `${url.origin}/.well-known/oauth-protected-resource${MCP_PATH}` };
};

const newSecret = (): string => randomBytes(32).toString('base64url');
const hash = (secret: string): string => createHash('sha256').update(secret).digest('hex');

/** True only while there is exactly one admin and it is this user, the same rule the tools have. */
const isOwner = (user: string): string => `(SELECT array_agg(p.id) FROM profiles p WHERE p.is_admin) = ARRAY[${user}]`;

export const checkOwner = async (query: Query, userId: string): Promise<boolean> => {
    const [row] = await query(`SELECT ${isOwner('$1::uuid')} AS owner`, [userId]);
    return row?.owner === true;
};

/** Saves the approval and returns its code, or null if this user may not approve. */
export const createCode = async (query: Query, config: McpConfig, userId: string, challenge: string): Promise<string | null> => {
    const code = newSecret();
    const rows = await query(
        `INSERT INTO mcp_grants (user_id, client_id, resource, redirect_uri, code_hash, code_challenge, code_expires_at)
         SELECT $1::uuid, $2, $3, $4, $5, $6, now() + make_interval(secs => ${CODE_SECONDS})
         WHERE ${isOwner('$1::uuid')} RETURNING id`,
        [userId, CLIENT.id, config.resource, CLIENT.redirectUri, hash(code), challenge],
    );
    return rows.length === 1 ? code : null;
};

export interface Tokens { access: string; refresh: string }

const newTokens = (): Tokens => ({ access: newSecret(), refresh: newSecret() });

/** The new pair as rows. `$1` and `$2` are their hashes. */
const TOKEN_ROWS = `(VALUES ($1, 'access', ${ACCESS_SECONDS}), ($2, 'refresh', ${REFRESH_SECONDS})) AS pair (token_hash, kind, seconds)`;

const verifierMatches = (verifier: string, challenge: string): boolean => {
    const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
    const expected = Buffer.from(challenge);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const revokeGrant = (query: Query, id: unknown) =>
    query('UPDATE mcp_grants SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1', [id]);

/** Swaps a code for tokens, or returns null. The first try uses the code up, even with a wrong verifier. */
export const redeemCode = async (query: Query, config: McpConfig, code: string, verifier: string): Promise<Tokens | null> => {
    const [grant] = await query(
        `UPDATE mcp_grants g SET code_used_at = now()
         WHERE g.code_hash = $1 AND g.code_used_at IS NULL AND g.code_expires_at > now() AND g.revoked_at IS NULL
         RETURNING g.id, g.code_challenge`,
        [hash(code)],
    );
    if (!grant) {
        // Used before: someone has a copy, so whatever the first use handed out stops working too.
        await query('UPDATE mcp_grants SET revoked_at = COALESCE(revoked_at, now()) WHERE code_hash = $1 AND code_used_at IS NOT NULL', [hash(code)]);
        return null;
    }
    if (!verifierMatches(verifier, String(grant.code_challenge))) {
        await revokeGrant(query, grant.id);
        return null;
    }
    const tokens = newTokens();
    const rows = await query(
        `INSERT INTO mcp_tokens (token_hash, grant_id, kind, expires_at)
         SELECT pair.token_hash, g.id, pair.kind, now() + make_interval(secs => pair.seconds)
         FROM mcp_grants g, ${TOKEN_ROWS}
         WHERE g.id = $3 AND g.revoked_at IS NULL AND g.client_id = $4 AND g.resource = $5 AND ${isOwner('g.user_id')}
         RETURNING kind`,
        [hash(tokens.access), hash(tokens.refresh), grant.id, CLIENT.id, config.resource],
    );
    return rows.length === 2 ? tokens : null;
};

/** Swaps a refresh token for a new pair, or returns null. One used before disconnects that approval. */
export const refreshTokens = async (query: Query, config: McpConfig, refresh: string): Promise<Tokens | null> => {
    const tokens = newTokens();
    // One statement, so a failure can't use up the old token without saving the new ones.
    const rows = await query(
        `WITH used AS (
            UPDATE mcp_tokens t SET used_at = now() FROM mcp_grants g
            WHERE t.token_hash = $3 AND t.kind = 'refresh' AND t.used_at IS NULL AND t.expires_at > now()
                AND g.id = t.grant_id AND g.revoked_at IS NULL AND g.client_id = $4 AND g.resource = $5 AND ${isOwner('g.user_id')}
            RETURNING t.grant_id
         )
         INSERT INTO mcp_tokens (token_hash, grant_id, kind, expires_at)
         SELECT pair.token_hash, used.grant_id, pair.kind, now() + make_interval(secs => pair.seconds)
         FROM used, ${TOKEN_ROWS}
         RETURNING kind`,
        [hash(tokens.access), hash(tokens.refresh), hash(refresh), CLIENT.id, config.resource],
    );
    if (rows.length === 2) return tokens;
    await query(
        `UPDATE mcp_grants g SET revoked_at = COALESCE(g.revoked_at, now()) FROM mcp_tokens t
         WHERE t.token_hash = $1 AND t.kind = 'refresh' AND t.grant_id = g.id
            AND t.used_at < now() - make_interval(secs => ${RACE_SECONDS})`,
        [hash(refresh)],
    );
    return null;
};

/** The user a request's access token belongs to, or null. */
export const findTokenUser = async (query: Query, config: McpConfig, access: string): Promise<string | null> => {
    const [row] = await query(
        `SELECT g.user_id FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id
         WHERE t.token_hash = $1 AND t.kind = 'access' AND t.expires_at > now()
            AND g.revoked_at IS NULL AND g.client_id = $2 AND g.resource = $3 AND ${isOwner('g.user_id')}`,
        [hash(access), CLIENT.id, config.resource],
    );
    return typeof row?.user_id === 'string' ? row.user_id : null;
};

/** Either of its tokens ends the whole connection. */
export const revokeToken = async (query: Query, token: string): Promise<void> => {
    await query(
        `UPDATE mcp_grants g SET revoked_at = COALESCE(g.revoked_at, now()) FROM mcp_tokens t
         WHERE t.token_hash = $1 AND t.grant_id = g.id`,
        [hash(token)],
    );
};

/** Expired tokens, and approvals with none left. */
export const deleteExpired = async (query: Query): Promise<void> => {
    await query("DELETE FROM mcp_tokens WHERE expires_at < now() - interval '1 day'", []);
    await query(
        `DELETE FROM mcp_grants g WHERE g.code_expires_at < now() - interval '1 day'
            AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.grant_id = g.id)`, [],
    );
};
