/**
 * The Navigator MCP server itself. server.ts runs this as a child process and starts a new one when
 * these files change, so nothing here needs a reconnect.
 *
 * Answers for the single admin profile. Database address: NEON_DATABASE_URL in the repo's .env. Statuses
 * kept in Notion are read when the NOTION_ variables there are set for that profile (see README.md).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { applicationsLoader, createNavigatorServer } from './navigatorServer';
import { renderPdfs } from './renderPdf';
import { createTools } from './tools';

// stdout carries the protocol; anything else printed there corrupts it.
for (const level of ['log', 'info', 'debug', 'warn'] as const) console[level] = (...args) => console.error(...args);

// When server.ts stops or replaces this process it closes stdin, and it exits once its calls are done. This caps the wait.
process.stdin.on('end', () => setTimeout(() => process.exit(), 60_000).unref());
process.stdout.on('error', error => console.error(error));

// Variables already set win over the file's.
const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const sql = neon(process.env.NEON_DATABASE_URL!);
const tools = createTools((text, params) => sql.query(text, params), renderPdfs, applicationsLoader(process.env));

await createNavigatorServer(tools).connect(new StdioServerTransport());
