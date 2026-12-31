/**
 * The same tools over the web, for api/mcp.ts. That function checks who is asking before it calls this.
 * scripts/build-mcp.mjs bundles this file into api/_mcp/online.js, because Vercel runs functions in plain
 * Node, which can't follow the imports in mcp/ and src/.
 */
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { applicationsLoader, createNavigatorServer } from './navigatorServer';
import { createTools, type Query } from './tools';

/** Database messages can name tables and quote saved values. The code stays, because the tools read it. */
const withoutDetails = (query: Query): Query => async (text, params) => {
    try {
        return await query(text, params);
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        console.error('Online MCP database error:', typeof code === 'string' ? code : 'unknown');
        throw Object.assign(new Error("Navigator's database didn't accept that. Check what is saved before trying again."), { code });
    }
};

/** `userId` is the signed-in user. The tools refuse if that isn't the one admin. */
export const handleMcpRequest = async (request: Request, { query, userId, env }: {
    query: Query;
    userId: string;
    env: Record<string, string | undefined>;
}): Promise<Response> => {
    const noPdfs = async (): Promise<never> => { throw new Error('PDFs can only be saved on a computer.'); };
    const tools: Partial<ReturnType<typeof createTools>> = createTools(withoutDetails(query), noPdfs, applicationsLoader(env), userId, false);
    // Needs Google Chrome and a folder on the user's own computer.
    delete tools.save_application_pdfs;
    const server = createNavigatorServer(tools);
    // Nothing is kept between requests: each one can reach a different copy of the function.
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
        await server.connect(transport);
        return await transport.handleRequest(request);
    } finally {
        await server.close();
    }
};
