import { AuthError, verifyUser, getCorsHeaders } from './_lib/verifyAuth.js';
import { describeFailure, fetchNotionApplications, notionConfig } from './_lib/notionApplications.js';

// GET returns the statuses and dates kept in Notion, for the one account set up to have them.
// Everyone else, and a deployment without the variables, gets null and Notion is never called.

async function handler(req: Request): Promise<Response> {
    const cors = getCorsHeaders(req);
    const reply = (body: object, status: number) => new Response(JSON.stringify(body), {
        headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
        status,
    });

    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

    try {
        const userId = await verifyUser(req.headers.get('Authorization'));
        if (req.method !== 'GET') return reply({ error: 'Method not allowed' }, 405);

        const config = notionConfig(process.env);
        if (!config || userId !== config.ownerId) return reply({ applications: null }, 200);
        return reply({ applications: await fetchNotionApplications(config) }, 200);
    } catch (error) {
        if (error instanceof AuthError) return reply({ error: 'Please sign in again.' }, 401);
        console.error('Applications API error:', describeFailure(error));
        return reply({ error: 'Unable to load your applications. Please try again.' }, 500);
    }
}

// See check-user-exists.ts for why this isn't a bare default function.
export default { fetch: handler };
