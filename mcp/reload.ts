/**
 * Stands between the MCP client and the real server, which runs as a child process, and replaces the
 * child when its files change. It only passes JSON-RPC lines along. Editing this file needs a reconnect.
 *
 * Several tools write to a live database, so a request is sent to one child once and never again.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';

type Id = string | number;
interface Message { id?: Id; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }

interface Child {
    proc: ChildProcess;
    /** Requests sent to it that it hasn't answered, keyed by their JSON id. */
    pending: Map<string, Id>;
    retiring: boolean;
    startedAt: number;
    startTimer?: NodeJS.Timeout;
}

export interface ReloadOptions {
    /** The server script, run with the same Node flags as this process (so tsx still applies). */
    server: string;
    /** Files and folders whose changes start a new server. */
    watch: string[];
    /** How often to look. A change is acted on once one whole interval passes without another. */
    pollMs?: number;
}

const OWN_ID = 'navigator-reload:';
const START_TIMEOUT = 30_000;
const log = (text: string) => process.stderr.write(`navigator reload: ${text}\n`);

/** Modification times and sizes, so a touched file counts as changed. Tests and dotfiles in folders don't. */
const fingerprint = (target: string): string => {
    try {
        const info = statSync(target);
        if (!info.isDirectory()) return `${target}:${info.mtimeMs}:${info.size}\n`;
        return readdirSync(target).filter(name => !name.startsWith('.') && !name.includes('.test.')).sort()
            .map(name => fingerprint(path.join(target, name))).join('');
    } catch {
        return ''; // Missing, or removed while being read.
    }
};

/** Splits on newline bytes only: readline also splits on U+2028, which JSON text may contain. */
const onLines = (stream: Readable, handle: (line: string, message: Message) => void) => {
    let rest = Buffer.alloc(0);
    stream.on('data', (chunk: Buffer) => {
        rest = Buffer.concat([rest, chunk]);
        for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
            const line = rest.toString('utf8', 0, end);
            rest = rest.subarray(end + 1);
            let message: unknown;
            try { message = JSON.parse(line); } catch { message = null; }
            if (message && typeof message === 'object') handle(line, message as Message);
            else log(`ignored a line that isn't JSON-RPC: ${line.slice(0, 200)}`);
        }
    });
};

export function runReloadingServer({ server, watch, pollMs = 1000 }: ReloadOptions): void {
    const snapshot = () => watch.map(fingerprint).join('');
    const children = new Set<Child>();
    let current: Child | null = null;
    let candidate: Child | null = null;
    /** Requests that arrived while no server was running. They have not been sent anywhere. */
    let queue: { line: string; id: Id }[] = [];
    let initializeParams: Message['params'];
    let initializeId: Id | undefined;
    let answeredInitialize = false;
    let initialized = false;
    let closing = false;
    /** Requests a server made to the client, under ids that are unique across servers. */
    const serverRequests = new Map<string, { child: Child; id: Id }>();
    let serverRequestCount = 0;
    let seen = snapshot();
    /** The files as they were when the newest server was started. */
    let attempted = seen;
    let timer: NodeJS.Timeout | undefined;

    const toClient = (message: Message | string) => {
        process.stdout.write(`${typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    };
    const toChild = (child: Child, message: Message | string) => {
        child.proc.stdin!.write(`${typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    };
    const fail = (id: Id, message: string) => toClient({ id, error: { code: -32603, message } });
    const running = (child: Child | null): child is Child => !!child && child.proc.exitCode === null && child.proc.signalCode === null;

    const send = (child: Child, line: string, id: Id) => {
        child.pending.set(JSON.stringify(id), id);
        toChild(child, line);
    };

    /** A replaced server is told to leave only once it has answered everything; it then exits by itself. */
    const retireIfDone = (child: Child) => {
        if (child.retiring && child.pending.size === 0) child.proc.stdin!.end();
    };

    const promote = (next: Child) => {
        clearTimeout(next.startTimer);
        const old = current;
        current = next;
        candidate = null;
        if (old) {
            old.retiring = true;
            retireIfDone(old);
        }
        toClient({ method: 'notifications/tools/list_changed' });
        toClient({ method: 'notifications/prompts/list_changed' });
        for (const { line, id } of queue.splice(0)) send(next, line, id);
        log('now running the latest code');
    };

    /** A replacement must go through the client's handshake and list its tools before it takes over. */
    const handshake = (child: Child, message: Message) => {
        if (message.error !== undefined) {
            log(`the new server refused to start: ${JSON.stringify(message.error)}`);
            child.proc.kill('SIGKILL');
        } else if (message.id === `${OWN_ID}initialize`) {
            toChild(child, { method: 'notifications/initialized' });
            toChild(child, { id: `${OWN_ID}tools`, method: 'tools/list' });
        } else if (current && snapshot() !== attempted) {
            // Files changed while it was loading, so it may hold a mix. Start again once they settle.
            attempted = '';
            candidate = null;
            clearTimeout(child.startTimer);
            child.proc.kill('SIGKILL');
        } else {
            promote(child);
        }
    };

    const fromChild = (child: Child, line: string, message: Message) => {
        if (typeof message.id === 'string' && message.id.startsWith(OWN_ID)) {
            if (child === candidate) handshake(child, message);
        } else if (child === candidate) {
            // Nothing else it says concerns the client until it takes over.
        } else if (message.method !== undefined && message.id !== undefined) {
            const id = `${OWN_ID}server:${++serverRequestCount}`;
            serverRequests.set(id, { child, id: message.id });
            toClient({ ...message, id });
        } else {
            toClient(line);
            if (message.id === undefined) return;
            if (message.id === initializeId) answeredInitialize = true;
            child.pending.delete(JSON.stringify(message.id));
            retireIfDone(child);
        }
    };

    const gone = (child: Child, how: string) => {
        if (!children.delete(child)) return;
        clearTimeout(child.startTimer);
        if (closing) return;
        for (const id of child.pending.values()) {
            fail(id, `The Navigator server stopped during this call (${how}). Any change it was making may or may not have been saved: check before trying again.`);
        }
        if (child === candidate) {
            candidate = null;
            log(`the new server didn't start (${how}); ${current ? 'the previous one keeps serving' : 'none is running'}. It's tried again after the next change.`);
            if (!current) for (const { id } of queue.splice(0)) fail(id, "The Navigator server can't start. See its log, fix the cause, then try again.");
        } else if (child === current) {
            current = null;
            log(`the server stopped (${how})`);
            // One that never got through the first handshake has nothing to resume.
            if (!answeredInitialize) {
                process.exitCode = 1;
                shutdown();
            } else if (Date.now() - child.startedAt > 5000) {
                start(); // One that dies sooner is only restarted by the next request, so it can't loop.
            }
        }
    };

    const launch = (): Child => {
        const proc = spawn(process.execPath, [...process.execArgv, server], { stdio: ['pipe', 'pipe', 'inherit'] });
        const child: Child = { proc, pending: new Map(), retiring: false, startedAt: Date.now() };
        children.add(child);
        onLines(proc.stdout!, (line, message) => fromChild(child, line, message));
        proc.stdin!.on('error', error => log(`couldn't write to the server: ${error.message}`));
        proc.on('error', error => {
            log(error.message);
            if (proc.pid === undefined) gone(child, error.message);
        });
        // 'close', not 'exit': by then every answer it wrote has been read.
        proc.on('close', (code, signal) => gone(child, signal ?? `exit code ${code}`));
        return child;
    };

    const start = () => {
        if (closing || candidate || !initializeParams) return;
        attempted = snapshot();
        const next = launch();
        candidate = next;
        next.startTimer = setTimeout(() => next.proc.kill('SIGKILL'), START_TIMEOUT);
        toChild(next, { id: `${OWN_ID}initialize`, method: 'initialize', params: initializeParams });
    };

    const fromClient = (line: string, message: Message) => {
        const { id, method } = message;
        if (method === undefined) {
            const asked = serverRequests.get(String(id));
            serverRequests.delete(String(id));
            if (asked && running(asked.child)) toChild(asked.child, { ...message, id: asked.id });
            return;
        }
        if (method === 'initialize' && id !== undefined) {
            initializeParams = message.params;
            initializeId = id;
        }
        if (method === 'notifications/initialized') initialized = true;

        if (id !== undefined) {
            // Until the first answer, send even to a dying server, so that the request gets an error when it closes.
            if (current && (running(current) || !answeredInitialize)) send(current, line, id);
            else {
                queue.push({ line, id });
                start();
            }
        } else if (method === 'notifications/cancelled') {
            // Goes to whichever server has the call. No answer follows, so stop waiting for one.
            const key = JSON.stringify(message.params?.requestId);
            queue = queue.filter(waiting => JSON.stringify(waiting.id) !== key);
            for (const child of children) {
                if (!child.pending.delete(key)) continue;
                toChild(child, line);
                retireIfDone(child);
            }
        } else if (running(current)) {
            toChild(current, line);
        }
    };

    function shutdown() {
        if (closing) return;
        closing = true;
        clearTimeout(timer);
        process.stdin.destroy();
        candidate?.proc.kill('SIGKILL');
        // Each server finishes the calls it has, then exits. This process exits after the last one.
        for (const child of children) child.proc.stdin!.end();
        setTimeout(() => children.forEach(child => child.proc.kill('SIGKILL')), 30_000).unref();
    }

    const poll = () => {
        const now = snapshot();
        if (now === seen && now !== attempted && initialized) start();
        seen = now;
        timer = setTimeout(poll, pollMs);
    };

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => {
            shutdown();
            children.forEach(child => child.proc.kill('SIGTERM'));
            setTimeout(() => children.forEach(child => child.proc.kill('SIGKILL')), 2000).unref();
        });
    }
    process.stdout.on('error', shutdown);
    process.stdin.on('end', shutdown);
    onLines(process.stdin, fromClient);
    current = launch();
    timer = setTimeout(poll, pollMs);
}
