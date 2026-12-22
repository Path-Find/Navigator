import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createTools } from '../../mcp/tools';

// The endpoint's real SQL, run against the real migration.
const db = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@neondatabase/serverless', () => ({
    neon: () => async (parts: TemplateStringsArray, ...values: unknown[]) =>
        (await (db.current as PGlite).query(parts.reduce((text, part, i) => `${text}$${i}${part}`), values)).rows,
}));
import endpoint from '../../api/contact';

const post = async (body: unknown) => (await endpoint.fetch(new Request('https://navigator.test/api/contact', {
    method: 'POST', body: JSON.stringify(body),
}))).status;
const pg = () => db.current as PGlite;
const valid = { name: ' Dana ', email: 'dana@example.com', company: '', message: 'Hello\0' };

beforeAll(async () => {
    db.current = new PGlite();
    await pg().exec('CREATE ROLE authenticated; CREATE ROLE anonymous; ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO authenticated;');
    await pg().exec(readFileSync('supabase/migrations/20261222000000_add_contact_messages.sql', 'utf8'));
});
afterAll(() => pg().close());
beforeEach(() => pg().exec('DELETE FROM contact_messages'));

it('saves a message that the MCP can read', async () => {
    expect(await post(valid)).toBe(200);
    const { list_contact_messages: tool } = createTools(async (text, params) => (await pg().query<Record<string, unknown>>(text, params)).rows);
    const { messages } = await tool.run(tool.input.parse({}));
    expect(messages).toMatchObject([{ name: 'Dana', email: 'dana@example.com', company: null, message: 'Hello' }]);
});

it('keeps signed-in users away from the messages', async () => {
    await pg().exec('SET ROLE authenticated');
    await expect(pg().query('SELECT * FROM contact_messages')).rejects.toThrow('permission denied');
    await pg().exec('RESET ROLE');
});

it.each([null, {}, { ...valid, message: ' ' }, { ...valid, email: 'nope' }, { ...valid, message: 'x'.repeat(5001) }])('refuses bad input %#', async body => {
    expect(await post(body)).toBe(400);
});

it('stops a flood', async () => {
    await pg().exec("INSERT INTO contact_messages (name, email, message) SELECT 'a', 'a@example.com', 'b' FROM generate_series(1, 30)");
    expect(await post(valid)).toBe(429);
});
