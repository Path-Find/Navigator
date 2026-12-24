import { expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => vi.fn());
const server = vi.hoisted(() => ({ down: true }));
const cache = vi.hoisted(() => ({ skills: null as unknown }));
vi.mock('./storage/storageCore', () => ({
    getUserId: async () => 'user',
    Vault: {
        getSecure: async (key: string) => {
            if (key === 'NAVIGATOR_TRANSCRIPT_CACHE') return null;
            return key === 'navigator_user_skills' && cache.skills ? cache.skills : [{ id: '1', name: 'SQL', title: 'Old copy', dateAdded: 1 }];
        },
        modifySecure: async (_key: string, change: (current: unknown) => unknown) => { cache.skills = change(cache.skills); },
    },
}));
vi.mock('../lib/auth-client', () => ({ authClient: {} }));
vi.mock('../lib/data-client', () => {
    const read: Record<string, unknown> = { then: (done: (r: unknown) => unknown) => Promise.resolve({ data: null, error: server.down ? new Error('offline') : null }).then(done) };
    for (const method of ['select', 'eq', 'limit', 'maybeSingle']) read[method] = () => read;
    return { dataClient: { from: () => ({ ...read, insert: writes, upsert: writes }) } };
});

import { Storage } from './storageService';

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
