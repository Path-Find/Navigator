import { expect, it, vi } from 'vitest';
import type { SavedJob } from '../types';

const writes = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => vi.fn());
const server = vi.hoisted(() => ({ down: true, hangs: false }));
const cache = vi.hoisted(() => ({ skills: null as unknown }));
vi.mock('./storage/storageCore', () => ({
    getUserId: async () => 'user',
    invalidateUserIdCache: () => {},
    Vault: {
        getSecure: async (key: string) => {
            if (key === 'NAVIGATOR_TRANSCRIPT_CACHE') return null;
            return key === 'navigator_user_skills' && cache.skills ? cache.skills : [{ id: '1', name: 'SQL', title: 'Old copy', dateAdded: 1 }];
        },
        modifySecure: async (_key: string, change: (current: unknown) => unknown) => { cache.skills = change(cache.skills); },
    },
}));
vi.mock('../lib/auth-client', () => ({ authClient: { getSession: session } }));
vi.mock('../lib/data-client', () => {
    const read: Record<string, unknown> = { then: (done: (r: unknown) => unknown) => (server.hangs ? new Promise(() => {}) : Promise.resolve({ data: null, error: server.down ? new Error('offline') : null })).then(done) };
    for (const method of ['select', 'eq', 'limit', 'maybeSingle']) read[method] = () => read;
    return { dataClient: { from: () => ({ ...read, insert: writes, upsert: writes }) } };
});

import { Storage } from './storageService';
import { watchEdits } from './storage/unsavedEdits';

it('does not overwrite server data with old local copies when the server list cannot be read', async () => {
    await Storage.syncLocalToCloud();
    expect(writes).not.toHaveBeenCalled();
});

it('uploads only skills this account never had, and marks them as its own', async () => {
    server.down = false;
    writes.mockResolvedValue({ error: null });
    cache.skills = [{ name: 'Removed elsewhere', user_id: 'user' }, { name: 'Added signed out', user_id: 'anonymous' }];
    await Storage.syncLocalToCloud();
    const sent = writes.mock.calls.flatMap(([rows]) => rows).filter(row => 'proficiency' in row);
    expect(sent.map(row => row.name)).toEqual(['Added signed out']);
    expect(cache.skills).toEqual([{ name: 'Removed elsewhere', user_id: 'user' }, { name: 'Added signed out', user_id: 'user' }]);
});

it.each([['is still valid', { user: {} }, true], ['has ended on the server', null, false]])('says what could not be saved, and whether the session %s', async (_name, current, signedIn) => {
    const { JobStorage } = await import('./storage/jobStorage');
    vi.spyOn(JobStorage, 'sendWaitingJobs').mockResolvedValueOnce({ id: '1', position: 'Planner', company: 'Example Works' } as SavedJob);
    session.mockResolvedValue({ data: { session: current } });
    expect(await Storage.sendUnsaved()).toEqual({ what: 'Planner at Example Works', isJob: true, signedIn });
    expect(session).toHaveBeenLastCalledWith({ forceFetch: true });
});

it('saves edits that are only on screen first, and says so when they could not be saved', async () => {
    const { JobStorage } = await import('./storage/jobStorage');
    const sendJobs = vi.spyOn(JobStorage, 'sendWaitingJobs').mockResolvedValue({ id: '1', position: 'Planner', company: 'Example Works' } as SavedJob);
    session.mockResolvedValue({ data: { session: null } });
    let unsaved = true;
    const save = vi.fn();
    const stop = watchEdits({ isUnsaved: () => unsaved, beforeSignOut: { save, what: 'your resume' } });
    expect(await Storage.sendUnsaved()).toEqual({ what: 'your resume', isJob: false, signedIn: false, onlyOnScreen: true });
    save.mockImplementation(async () => { unsaved = false; });
    expect(await Storage.sendUnsaved()).toMatchObject({ what: 'Planner at Example Works' });
    expect(save).toHaveBeenCalledTimes(2);
    stop();
    sendJobs.mockRestore();
});

it('gives up on a server that never answers, so the rest of the app can load', async () => {
    vi.useFakeTimers();
    server.hangs = true;
    const done = vi.fn();
    void Storage.syncLocalToCloud().then(done);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(done).toHaveBeenCalled();
    server.hangs = false;
    vi.useRealTimers();
});
