import { neon } from '@neondatabase/serverless';
import { getCorsHeaders } from './_lib/verifyAuth.js';

// Public endpoint: people join the waitlist before they have an account, and the
// Data API client refuses to send anything without a signed-in user's token.

const sql = neon(process.env.NEON_DATABASE_URL!);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SOURCE = /^[\w-]{1,64}$/;

async function handler(req: Request): Promise<Response> {
    const cors = getCorsHeaders(req);
    const reply = (body: object, status: number) => new Response(JSON.stringify(body), {
        headers: { ...cors, 'Content-Type': 'application/json' },
        status,
    });

    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

    const body = await req.json().catch(() => null) as { email?: unknown; source?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.toLowerCase().trim() : '';
    if (email.length > 254 || !EMAIL.test(email)) {
        return reply({ error: 'Please enter a valid email address.' }, 400);
    }
    const source = typeof body?.source === 'string' && SOURCE.test(body.source) ? body.source : 'auth_modal';

    try {
        await sql`
            INSERT INTO waitlist (email, source)
            SELECT ${email}::text, ${source}::text
            WHERE NOT EXISTS (SELECT 1 FROM waitlist WHERE email = ${email} AND source = ${source})
        `;
        return reply({ success: true }, 200);
    } catch (error) {
        console.error('join-waitlist error:', error instanceof Error ? error.message : String(error));
        return reply({ error: 'Unable to join the waitlist. Please try again.' }, 500);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
