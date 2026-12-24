// Bundles the MCP tools for api/mcp.ts. Vercel runs functions in plain Node, where the imports in mcp/ and
// src/ don't resolve (no file extensions, and a JSON import). Installed packages stay outside the bundle.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const buildMcp = () => build({
    absWorkingDir: root,
    entryPoints: ['mcp/online.ts'],
    outfile: 'api/_mcp/online.js',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    packages: 'external',
    metafile: true,
    logLevel: 'warning',
});

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildMcp();
