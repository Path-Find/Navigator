import { expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ AuthError: class extends Error {}, verifyUser: vi.fn() }));
vi.mock('@neondatabase/serverless', () => ({ neon: () => async () => { throw new Error('database down'); } }));
vi.mock('../../api/_lib/verifyAuth.js', () => ({ ...auth, getCorsHeaders: () => ({}) }));
import profile from '../../api/profile';

it('separates "sign in again" from "the server failed"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = async () => (await profile.fetch(new Request('https://app.test/api/profile'))).status;
    auth.verifyUser.mockRejectedValueOnce(new auth.AuthError('expired'));
    expect(await get()).toBe(401);
    auth.verifyUser.mockResolvedValueOnce('me');
    expect(await get()).toBe(500);
});
