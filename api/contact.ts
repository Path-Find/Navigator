import { neon } from '@neondatabase/serverless';
import { getCorsHeaders } from './_lib/verifyAuth.js';

// Public endpoint for the contact form, which works without an account.
// Messages are read through the Navigator MCP (list_contact_messages).

const sql = neon(process.env.NEON_DATABASE_URL!);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PER_HOUR = 30; // everyone combined, so a bot can't fill the table

async function handler(req: Request): Promise<Response> {
    const cors = getCorsHeaders(req);
    const reply = (body: object, status: number) => new Response(JSON.stringify(body), {
        headers: { ...cors, 'Content-Type': 'application/json' },
        status,
    });

    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    // Postgres text can't hold a null character.
    const field = (key: string) => typeof body?.[key] === 'string' ? (body[key] as string).replaceAll('\0', '').trim() : '';
    const [name, email, company, message] = ['name', 'email', 'company', 'message'].map(field);
    if (!name || !message) return reply({ error: 'Please enter your name and a message.' }, 400);
    if (email.length > 254 || !EMAIL.test(email)) return reply({ error: 'Please enter a valid email address.' }, 400);
    if (name.length > 200 || company.length > 200 || message.length > 5000) {
        return reply({ error: 'That message is too long. Please keep it under 5,000 characters.' }, 400);
    }

    try {
        const rows = await sql`
            INSERT INTO contact_messages (name, email, company, message)
            SELECT ${name}::text, ${email}::text, ${company || null}::text, ${message}::text
            WHERE (SELECT count(*) FROM contact_messages WHERE created_at > now() - interval '1 hour') < ${MAX_PER_HOUR}::int
            RETURNING id
        `;
        if (rows.length === 0) return reply({ error: 'Too many messages right now. Please try again in an hour.' }, 429);
        return reply({ success: true }, 200);
    } catch (error) {
        console.error('contact error:', error instanceof Error ? error.message : String(error));
        return reply({ error: 'Your message was not sent. Please try again.' }, 500);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
