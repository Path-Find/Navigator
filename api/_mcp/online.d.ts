// Types for online.js, which `npm run build` makes from mcp/online.ts (scripts/build-mcp.mjs).
import type { Query } from '../_lib/accountData.js';

export function handleMcpRequest(request: Request, options: {
    query: (...args: Parameters<Query>) => ReturnType<Query>;
    userId: string;
    env: Record<string, string | undefined>;
}): Promise<Response>;
