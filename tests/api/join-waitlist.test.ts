import { beforeEach, expect, it, vi } from 'vitest';

const { sql } = vi.hoisted(() => ({ sql: vi.fn() }));
vi.mock('@neondatabase/serverless', () => ({ neon: () => sql }));

import endpoint from '../../api/join-waitlist';

const post = (body: unknown) => endpoint.fetch(new Request('https://navigator.test/api/join-waitlist', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
}));

beforeEach(() => { sql.mockReset().mockResolvedValue([]); });

it('saves a signed-out visitor, with the email tidied', async () => {
    const res = await post({ email: ' New@Example.com ', source: 'feature_resume' });
    expect(res.status).toBe(200);
    expect(sql.mock.calls[0].slice(1)).toEqual(['new@example.com', 'feature_resume', 'new@example.com', 'feature_resume']);
});

it('swaps an unexpected source for the default', async () => {
    await post({ email: 'a@example.com', source: 'x'.repeat(500) });
    expect(sql.mock.calls[0][2]).toBe('auth_modal');
});

it.each([{}, { email: 'nope' }, { email: 5 }, { email: `${'a'.repeat(300)}@example.com` }, 'not json'])('refuses %j', async body => {
    expect((await post(body)).status).toBe(400);
    expect(sql).not.toHaveBeenCalled();
});

it('hides database errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sql.mockRejectedValue(new Error('relation "waitlist" does not exist'));
    const res = await post({ email: 'a@example.com' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Unable to join the waitlist. Please try again.');
});
