import { expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => vi.fn());
vi.mock('./storage/storageCore', () => ({
    getUserId: async () => 'user',
    Vault: { getSecure: async () => [{ id: '1', name: 'SQL', title: 'Old copy', dateAdded: 1 }] },
}));
vi.mock('../lib/auth-client', () => ({ authClient: {} }));
vi.mock('../lib/data-client', () => {
    const read: Record<string, unknown> = { then: (done: (r: unknown) => unknown) => Promise.resolve({ data: null, error: new Error('offline') }).then(done) };
    for (const method of ['select', 'eq', 'limit', 'maybeSingle']) read[method] = () => read;
    return { dataClient: { from: () => ({ ...read, insert: writes, upsert: writes }) } };
});

import { Storage } from './storageService';

it('does not overwrite server data with old local copies when the server list cannot be read', async () => {
    await Storage.syncLocalToCloud();
    expect(writes).not.toHaveBeenCalled();
});
