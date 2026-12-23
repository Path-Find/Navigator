import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const TSX = path.resolve(here, '../node_modules/.bin/tsx');

// Stands in for app.ts. It answers like the SDK does, including saying nothing for a cancelled call.
const SERVER = `
import { appendFileSync, existsSync } from 'node:fs';
import { names } from './dep.mjs';
const root = new URL('..', import.meta.url).pathname;
if (existsSync(root + '.env')) process.loadEnvFile(root + '.env');
const note = text => appendFileSync(root + 'log', text + ' ' + process.pid + '\\n');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const cancelled = new Set();
const answer = (id, value) => { if (!cancelled.has(id)) send({ id, result: value }); };
let asked;
let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    const lines = (rest + chunk).split('\\n');
    rest = lines.pop();
    for (const line of lines) {
        const { id, method, params, result } = JSON.parse(line);
        if (method === 'initialize') answer(id, { protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fixture', version: '1' } });
        else if (method === 'tools/list') answer(id, { tools: names.map(name => ({ name })) });
        else if (method === 'notifications/cancelled') cancelled.add(params.requestId);
        else if (method === undefined) answer(asked, { client: result, idCameBack: id });
        else if (method === 'tools/call') {
            const { name, arguments: input } = params;
            note(name);
            if (name === 'echo') answer(id, input);
            else if (name === 'who') answer(id, { pid: process.pid, front: process.ppid, outside: process.env.OUTSIDE, file: process.env.FROM_FILE });
            else if (name === 'ask') { asked = id; send({ id: 1, method: 'roots/list' }); }
            else if (name === 'crash') process.exit(7);
            else if (name === 'slow') {
                const wait = setInterval(() => {
                    if (!existsSync(root + 'release')) return;
                    clearInterval(wait);
                    note('finished');
                    answer(id, { pid: process.pid });
                }, 20);
            }
        }
    }
});
process.on('exit', () => note('exit'));
`;

interface Reply {
    id?: string | number;
    method?: string;
    result?: { pid: number; front: number; outside: string; file: string; tools: { name: string }[] } & Record<string, unknown>;
    error?: { message: string };
}

let root: string;
let front: ChildProcessWithoutNullStreams;
let received: Reply[];
let stderr: string;
let exit: Promise<number | null>;
let nextId: number;

const WAIT = { timeout: 20_000, interval: 20 };
const file = (name: string) => path.join(root, name);
const tools = (...names: string[]) => writeFile(file('src/dep.mjs'), `export const names = ${JSON.stringify(names)};\n`);
const log = async () => (await readFile(file('log'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => line.split(' '));
const logged = async (event: string) => (await log()).filter(([name]) => name === event).map(([, pid]) => Number(pid));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const send = (message: object) => front.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const replies = (id: string | number) => received.filter(reply => reply.id === id && !reply.method);
const reply = (id: string | number) => vi.waitFor(() => { expect(replies(id)).toHaveLength(1); return replies(id)[0]; }, WAIT);
const request = (method: string, params?: object) => {
    const id = ++nextId;
    send({ id, method, params });
    return reply(id);
};
const call = (name: string, input: object = {}) => request('tools/call', { name, arguments: input });
const listed = async () => (await request('tools/list')).result!.tools.map(tool => tool.name);
const changes = () => received.filter(message => message.method === 'notifications/tools/list_changed').length;
const changed = (times = 1) => vi.waitFor(() => expect(changes()).toBeGreaterThanOrEqual(times), WAIT);
const said = (text: string) => vi.waitFor(() => expect(stderr).toContain(text), WAIT);
const gone = (...pids: number[]) => vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), WAIT);

const launch = () => {
    front = spawn(TSX, [file('front.mjs')], { env: { ...process.env, OUTSIDE: 'from outside' } });
    received = [];
    stderr = '';
    nextId = 0;
    let rest = '';
    front.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop()!;
        received.push(...lines.map(line => JSON.parse(line) as Reply));
    });
    front.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    exit = new Promise(resolve => front.on('exit', resolve));
};
const initialize = () => request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
const connect = async () => {
    launch();
    await initialize();
    send({ method: 'notifications/initialized' });
};

beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), 'navigator-reload-')));
    await mkdir(file('src'));
    await writeFile(file('src/server.mjs'), SERVER);
    await tools('one');
    await writeFile(file('front.mjs'), `
import { runReloadingServer } from ${JSON.stringify(pathToFileURL(path.join(here, 'reload.ts')).href)};
runReloadingServer({ server: ${JSON.stringify(file('src/server.mjs'))}, watch: [${JSON.stringify(file('src'))}, ${JSON.stringify(file('.env'))}], pollMs: 100 });
`);
});

afterEach(async () => {
    front.stdin.destroy();
    front.kill();
    await exit;
    // Only processes this test started: each server writes its own id to the log.
    for (const [, pid] of await log()) if (alive(Number(pid))) process.kill(Number(pid), 'SIGKILL');
    await rm(root, { recursive: true, force: true });
});

describe('reloading MCP front', { timeout: 60_000 }, () => {
    it('passes messages through both ways unchanged', async () => {
        await connect();
        expect(await listed()).toEqual(['one']);

        // Larger than a pipe buffer, with characters that are split across chunks and that readline treats as line ends.
        const text = `é\u2028\u2029${'漢'.repeat(100_000)}`;
        expect((await call('echo', { text })).result).toEqual({ text });

        // 7 and "7" are different requests.
        send({ id: 70, method: 'tools/call', params: { name: 'echo', arguments: { n: 1 } } });
        send({ id: '70', method: 'tools/call', params: { name: 'echo', arguments: { n: 2 } } });
        expect((await reply(70)).result).toEqual({ n: 1 });
        expect((await reply('70')).result).toEqual({ n: 2 });

        // A request from the server gets an id of its own, and the client's answer goes back under the old one.
        send({ id: 'q', method: 'tools/call', params: { name: 'ask' } });
        const asked = await vi.waitFor(() => { const found = received.find(message => message.method === 'roots/list'); expect(found).toBeDefined(); return found!; }, WAIT);
        send({ id: asked.id, result: { roots: [] } });
        expect((await reply('q')).result).toEqual({ client: { roots: [] }, idCameBack: 1 });
    });

    it('reloads after a change to an imported file and says the tools changed', async () => {
        await connect();
        const before = (await call('who')).result!.pid;
        await tools('one', 'two');
        await changed();

        expect(received.some(message => message.method === 'notifications/prompts/list_changed')).toBe(true);
        expect(await listed()).toEqual(['one', 'two']);
        expect((await call('who')).result!.pid).not.toBe(before);
        // The new server's handshake stays between it and the front.
        expect(received.filter(message => String(message.id).startsWith('navigator-reload'))).toEqual([]);
        await gone(before);
        expect(await logged('exit')).toContain(before);
    });

    it('keeps the old server while a change is broken, and takes the fix', async () => {
        await connect();
        const before = (await call('who')).result!.pid;
        await writeFile(file('src/dep.mjs'), 'export const names = [\n');
        await said('keeps serving');

        expect((await call('who')).result!.pid).toBe(before);
        expect(await listed()).toEqual(['one']);
        expect(changes()).toBe(0);

        await tools('one', 'fixed');
        await changed();
        expect(await listed()).toEqual(['one', 'fixed']);
    });

    it('starts again when files change while the new server is loading', async () => {
        await connect();
        await writeFile(file('src/dep.mjs'), `
import { appendFileSync, existsSync } from 'node:fs';
appendFileSync(new URL('../log', import.meta.url), 'loading ' + process.pid + '\\n');
while (!existsSync(new URL('../release', import.meta.url))) await new Promise(resolve => setTimeout(resolve, 20));
export const names = ['stale'];
`);
        await vi.waitFor(async () => expect(await logged('loading')).toHaveLength(1), WAIT);
        const [stale] = await logged('loading');
        await tools('final');
        await writeFile(file('release'), '');
        await changed();

        expect(await listed()).toEqual(['final']);
        expect(changes()).toBe(1);
        await gone(stale);
    });

    it('takes new .env values, while variables set outside still win', async () => {
        await writeFile(file('.env'), 'FROM_FILE=first\nOUTSIDE=from-file\n');
        await connect();
        expect((await call('who')).result).toMatchObject({ file: 'first', outside: 'from outside' });

        await writeFile(file('.env'), 'FROM_FILE=second\nOUTSIDE=from-file\n');
        await changed();
        expect((await call('who')).result).toMatchObject({ file: 'second', outside: 'from outside' });
    });

    it('lets a call in flight finish on the old server, once', async () => {
        await connect();
        send({ id: 'slow', method: 'tools/call', params: { name: 'slow' } });
        await vi.waitFor(async () => expect(await logged('slow')).toHaveLength(1), WAIT);
        const [old] = await logged('slow');

        await tools('two');
        await changed();
        expect((await call('who')).result!.pid).not.toBe(old);
        expect(alive(old)).toBe(true);
        expect(replies('slow')).toEqual([]);

        await writeFile(file('release'), '');
        expect((await reply('slow')).result).toEqual({ pid: old });
        await gone(old);
        expect(await logged('slow')).toEqual([old]);
        expect(replies('slow')).toHaveLength(1);
    });

    it('lets a cancelled call finish its work before the old server leaves', async () => {
        await connect();
        send({ id: 'slow', method: 'tools/call', params: { name: 'slow' } });
        await vi.waitFor(async () => expect(await logged('slow')).toHaveLength(1), WAIT);
        const [old] = await logged('slow');
        send({ method: 'notifications/cancelled', params: { requestId: 'slow' } });

        await tools('two');
        await changed();
        await writeFile(file('release'), '');
        await gone(old);
        expect(await logged('finished')).toEqual([old]);
        expect(replies('slow')).toEqual([]);
    });

    it('gives one error for a call whose server crashed, and does not run it again', async () => {
        await connect();
        const crashed = await call('crash');
        expect(crashed.error!.message).toContain('may or may not have been saved');

        // The next call starts a fresh server.
        const after = (await call('who')).result!.pid;
        expect(await logged('crash')).toHaveLength(1);
        expect((await logged('crash'))[0]).not.toBe(after);
        expect(replies(crashed.id!)).toHaveLength(1);
    });

    it('answers with an error and exits when the server cannot start at all', async () => {
        await writeFile(file('src/dep.mjs'), 'export const names = [\n');
        launch();
        expect((await initialize()).error).toBeDefined();
        expect(await exit).toBe(1);
    });

    it('finishes the call in flight, then leaves nothing running, when the client closes', async () => {
        await connect();
        send({ id: 'slow', method: 'tools/call', params: { name: 'slow' } });
        await vi.waitFor(async () => expect(await logged('slow')).toHaveLength(1), WAIT);
        const [server] = await logged('slow');

        front.stdin.end();
        await writeFile(file('release'), '');
        expect((await reply('slow')).result).toEqual({ pid: server });
        expect(await exit).toBe(0);
        await gone(server);
    });

    it.each(['SIGTERM', 'SIGINT'] as const)('leaves nothing running after %s', async signal => {
        await connect();
        const { pid, front: frontPid } = (await call('who')).result!;
        front.kill(signal);
        await exit;
        await gone(pid, frontPid);
    });

    it('leaves no server behind if the front itself dies', async () => {
        await connect();
        const { pid, front: frontPid } = (await call('who')).result!;
        process.kill(frontPid, 'SIGKILL');
        await gone(pid, frontPid);
    });
});
