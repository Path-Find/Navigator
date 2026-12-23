/**
 * Navigator MCP server: lets Claude read and update the user's own job search,
 * so scoring and cover letters run on a Claude subscription instead of a paid API.
 *
 * Runs over stdio on this Mac only (no network port). This is the front: the server itself is app.ts,
 * run as a child process and restarted when the code or settings it uses change (see reload.ts).
 * Don't load .env here, or a restarted server would inherit the old values.
 *
 * Register: claude mcp add -s user navigator -- "<repo>/node_modules/.bin/tsx" "<repo>/mcp/server.ts"
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReloadingServer } from './reload';

const here = (relative: string) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), relative);

runReloadingServer({
    server: here('app.ts'),
    watch: [
        here('.'), here('../src'), here('../api/_lib'), here('../.env'), here('../package-lock.json'),
        // Written when an install finishes, which is after package-lock.json changes on a pull.
        here('../node_modules/.package-lock.json'),
    ],
});
