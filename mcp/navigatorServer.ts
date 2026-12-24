/** Puts the tools on an MCP server. Shared by the one on this Mac (app.ts) and the online one (online.ts). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { fetchNotionApplications, notionConfig } from '../api/_lib/notionApplications';
import type { createTools, LoadApplications } from './tools';

type Tools = Partial<ReturnType<typeof createTools>>;

/** Reads statuses from Notion for the one account set up to keep them there. */
export const applicationsLoader = (env: Record<string, string | undefined>): LoadApplications | undefined => {
    const notion = notionConfig(env);
    return notion ? async userId => userId === notion.ownerId ? fetchNotionApplications(notion) : null : undefined;
};

export const createNavigatorServer = (tools: Tools): McpServer => {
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
    return server;
};
