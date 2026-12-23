import { neon } from '@neondatabase/serverless';
import { AuthError, verifyUser, getCorsHeaders } from './_lib/verifyAuth.js';
import { deleteAccount, exportPage, parseCursor, type Query, type Transaction } from './_lib/accountData.js';

// GET exports one page of everything stored about the caller; DELETE removes the account.

const sql = neon(process.env.NEON_DATABASE_URL!);

const query: Query = async (text, params) => await sql.query(text, params) as Record<string, unknown>[];
const transaction: Transaction = async (statements) => {
    await sql.transaction(statements.map(({ text, params }) => sql.query(text, params)));
};

async function handler(req: Request): Promise<Response> {
    const cors = getCorsHeaders(req);
    const reply = (body: object, status: number) => new Response(JSON.stringify(body), {
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        status,
    });

    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

    try {
        // The only source of the user id: nothing in the request can name another account.
        const userId = await verifyUser(req.headers.get('Authorization'));

        if (req.method === 'GET') {
            const cursor = parseCursor(new URL(req.url).searchParams.get('cursor'));
            if (!cursor) return reply({ error: 'Unable to export your data. Please try again.' }, 400);
            return reply(await exportPage(query, userId, cursor), 200);
        }

        if (req.method === 'DELETE') {
            const body = await req.json().catch(() => null) as { confirm?: unknown } | null;
            if (body?.confirm !== 'DELETE') return reply({ error: 'Type DELETE to confirm.' }, 400);
            await deleteAccount(transaction, userId);
            return reply({ success: true }, 200);
        }

        return reply({ error: 'Method not allowed' }, 405);
    } catch (error) {
        if (error instanceof AuthError) return reply({ error: 'Please sign in again.' }, 401);
        // Database messages can quote row values, so only the error code is logged.
        console.error('Account API error:', (error as { code?: string }).code ?? (error as Error).name);
        return reply({
            error: req.method === 'DELETE'
                ? 'Unable to delete your account. Please try again.'
                : 'Unable to export your data. Please try again.',
        }, 500);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
