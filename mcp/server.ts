/**
 * Navigator MCP server: lets Claude read and update the user's own job search,
 * so scoring and cover letters run on a Claude subscription instead of a paid API.
 *
 * Runs over stdio on this Mac only (no network port) and answers for the single
 * admin profile. Database address: NEON_DATABASE_URL in the repo's .env.
 *
 * Register: claude mcp add -s user navigator -- "<repo>/node_modules/.bin/tsx" "<repo>/mcp/server.ts"
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { renderPdfs } from './renderPdf';
import { createTools } from './tools';

// stdout carries the protocol; anything else printed there corrupts it.
for (const level of ['log', 'info', 'debug', 'warn'] as const) console[level] = (...args) => console.error(...args);

if (!process.env.NEON_DATABASE_URL) {
    process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env'));
}
const sql = neon(process.env.NEON_DATABASE_URL!);
const tools = createTools((text, params) => sql.query(text, params), renderPdfs);

const server = new McpServer({ name: 'navigator', version: '1.0.0' });
for (const [name, tool] of Object.entries(tools)) {
    server.registerTool(name, {
        description: tool.description,
        inputSchema: tool.input.shape,
        annotations: tool.annotations,
    }, async (input: unknown) => {
        try {
            const result = await (tool.run as (value: unknown) => Promise<unknown>)(input);
            return { content: [{ type: 'text' as const, text: typeof result === 'string' ? result : JSON.stringify(result) }] };
        } catch (error) {
            return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] };
        }
    });
}

// Shows up as a command, /mcp__navigator__interview in Claude Code.
server.registerPrompt('interview', {
    description: 'Talk through your experience, and Claude turns it into stories for your applications',
}, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Interview me about my experience. Call start_interview and follow what it says.' } }],
}));

await server.connect(new StdioServerTransport());
