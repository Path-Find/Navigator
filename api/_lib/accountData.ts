// Export and deletion of everything stored about one account (api/account.ts).
// The database connection is the owner role, which bypasses row security, so
// every statement here must filter by the verified user's id.

export type Query = (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
export type Transaction = (statements: { text: string; params: unknown[] }[]) => Promise<void>;

// Email-only tables have no user id. An unverified address may be someone else's,
// so their rows only count once the address is verified.
const BY_EMAIL = 'lower(t.email) IN (SELECT lower(u.email) FROM neon_auth."user" u WHERE u.id = $1::uuid AND u."emailVerified")';
const BY_USER = 't.user_id = $1::uuid';

// Rows without an `id` column are paged by a hash of their content.
const ANY_KEY = "COALESCE(to_jsonb(t)->>'id', md5(to_jsonb(t)::text))";

const EXPORT_TABLES = [
    { name: 'account', from: 'neon_auth."user"', where: 't.id = $1::uuid' },
    { name: 'profile', from: 'profiles', where: 't.id = $1::uuid' },
    { name: 'jobs', from: 'jobs', where: BY_USER },
    { name: 'resumes', from: 'resumes', where: BY_USER },
    { name: 'transcripts', from: 'transcripts', where: BY_USER },
    { name: 'role_models', from: 'role_models', where: BY_USER },
    { name: 'target_jobs', from: 'target_jobs', where: BY_USER },
    { name: 'user_skills', from: 'user_skills', where: BY_USER },
    { name: 'daily_usage', from: 'daily_usage', where: BY_USER },
    { name: 'feedback', from: 'feedback', where: BY_USER },
    { name: 'rd_modeling_feedback', from: 'rd_modeling_feedback', where: BY_USER },
    // Keyed on the column itself so a page doesn't have to read every prompt to sort.
    { name: 'logs', from: 'logs', where: BY_USER, key: 't.id::text' },
    { name: 'contact_messages', from: 'contact_messages', where: BY_EMAIL },
    { name: 'waitlist', from: 'waitlist', where: BY_EMAIL },
    // When Claude was connected. mcp_tokens has nothing but hashes and dates, so it isn't here.
    { name: 'mcp_grants', from: 'mcp_grants', where: BY_USER },
];

// Vercel rejects response bodies over 4.5 MB.
const PAGE_BYTES = 3_000_000;
const PAGE_ROWS = 200;

interface Cursor { table: number; after: string }

export interface ExportPage {
    tables: Record<string, unknown[]>;
    next: string | null;
}

/** Returns null for a cursor this module did not produce. */
export function parseCursor(value: string | null): Cursor | null {
    if (value === null) return { table: 0, after: '' };
    try {
        const { table, after } = JSON.parse(value) as Cursor;
        const valid = Number.isInteger(table) && table >= 0 && table < EXPORT_TABLES.length && typeof after === 'string';
        return valid ? { table, after } : null;
    } catch {
        return null;
    }
}

export async function exportPage(
    query: Query,
    userId: string,
    cursor: Cursor,
    pageBytes = PAGE_BYTES,
): Promise<ExportPage> {
    const tables: Record<string, unknown[]> = {};
    let { table, after } = cursor;
    let used = 0;
    const stop = () => ({ tables, next: JSON.stringify({ table, after }) });

    while (table < EXPORT_TABLES.length) {
        const { name, from, where, key = ANY_KEY } = EXPORT_TABLES[table];
        // The first row always comes back, however large, so paging can't stall.
        // Keys are picked before rows are built, so Postgres only reads this page's rows in full.
        const rows = await query(
            `WITH picked AS (
                SELECT t.ctid AS row_id, (${key}) COLLATE "C" AS sort_key
                FROM ${from} t
                WHERE ${where} AND (${key}) COLLATE "C" > $2::text
                ORDER BY sort_key LIMIT ${PAGE_ROWS}
            ), batch AS (
                SELECT to_jsonb(t) - 'inbound_email_token' - 'password' - 'code_hash' - 'code_challenge' AS item, picked.sort_key
                FROM picked JOIN ${from} t ON t.ctid = picked.row_id
            ), sized AS (
                SELECT item, sort_key, octet_length(item::text) AS size,
                       sum(octet_length(item::text)) OVER (ORDER BY sort_key) AS total
                FROM batch
            )
            SELECT item, sort_key, size::int AS size, total::int AS total,
                   (SELECT count(*) FROM batch)::int AS found
            FROM sized WHERE total <= $3::int OR total = size ORDER BY sort_key`,
            [userId, after, pageBytes - used],
        );
        tables[name] ??= [];
        if (rows.length > 0) {
            if (used > 0 && used + Number(rows[0].size) > pageBytes) return stop();
            tables[name].push(...rows.map(row => row.item));
            const last = rows[rows.length - 1];
            used += Number(last.total);
            after = String(last.sort_key);
            const found = Number(last.found);
            if (rows.length < found) return stop();
            if (found === PAGE_ROWS) continue;
        }
        table += 1;
        after = '';
    }
    return { tables, next: null };
}

/** All or nothing. Order matters: profiles does not cascade from the auth user. */
export async function deleteAccount(transaction: Transaction, userId: string): Promise<void> {
    const remove = (from: string, where: string) => ({ text: `DELETE FROM ${from} t WHERE ${where}`, params: [userId] });
    await transaction([
        remove('feedback', BY_USER),
        remove('rd_modeling_feedback', BY_USER),
        remove('logs', BY_USER),
        remove('daily_usage', BY_USER),
        remove('user_skills', BY_USER),
        remove('target_jobs', BY_USER),
        remove('role_models', BY_USER),
        remove('jobs', BY_USER),
        remove('resumes', BY_USER),
        remove('transcripts', BY_USER),
        // Its tokens go with it.
        remove('mcp_grants', BY_USER),
        // These read the auth user's email, so they run before it is gone.
        remove('contact_messages', BY_EMAIL),
        remove('waitlist', BY_EMAIL),
        // Sign-in codes and reset tokens have no foreign key to the user.
        remove('neon_auth.verification', `t.value = $1::text OR EXISTS (
            SELECT 1 FROM neon_auth."user" u WHERE u.id = $1::uuid
            AND (lower(t.identifier) = lower(u.email) OR right(lower(t.identifier), length(u.email) + 1) = '-' || lower(u.email)))`),
        remove('profiles', 't.id = $1::uuid'),
        remove('neon_auth."user"', 't.id = $1::uuid'),
    ]);
}
