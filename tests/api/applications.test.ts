import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applicationFinder, effectiveStatus, hasApplied, normalizeLink, type NotionApplication } from '../../api/_lib/notionApplications';

// Nothing here may reach Notion: fetch is replaced outright.
const auth = vi.hoisted(() => ({ AuthError: class extends Error {}, verifyUser: vi.fn() }));
vi.mock('../../api/_lib/verifyAuth.js', () => ({ ...auth, getCorsHeaders: () => ({}) }));
import route from '../../api/applications';

const notion = vi.fn();
const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

const page = (url: string | null, extra: Record<string, unknown> = {}, status = 'Submitted') => ({
    url: 'https://notion.example/page', last_edited_time: '2026-01-01T00:00:00.000Z',
    properties: {
        Name: { title: [] }, URL: { url }, Status: { status: { name: status } },
        Submitted: { date: { start: '2026-12-23T23:30:00.000-05:00' } }, Interview: { date: null }, Decision: { date: null },
    },
    ...extra,
});
const answer = (results: unknown[], next: string | null = null) => new Response(JSON.stringify({ results, has_more: Boolean(next), next_cursor: next }));
const get = async (method = 'GET') => {
    const response = await route.fetch(new Request('https://app.test/api/applications', { method }));
    return { status: response.status, cache: response.headers.get('Cache-Control'), body: await response.json() };
};
const configure = () => {
    vi.stubEnv('NOTION_TOKEN', 'made-up-token');
    vi.stubEnv('NOTION_APPLICATIONS_DATABASE_ID', 'made-up-database');
    vi.stubEnv('NOTION_OWNER_USER_ID', 'owner');
};

beforeEach(() => {
    vi.stubGlobal('fetch', notion);
    notion.mockReset();
    logged.mockClear();
    auth.verifyUser.mockReset().mockResolvedValue('owner');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('the applications route', () => {
    it('reads every page and returns only the fields the app needs, newest edit first', async () => {
        configure();
        notion.mockResolvedValueOnce(answer([page('https://jobs.example/1'), page(null), page('https://jobs.example/gone', { in_trash: true })], 'next'))
            .mockResolvedValueOnce(answer([page('https://jobs.example/2', { last_edited_time: '2026-02-01T00:00:00.000Z' }, 'Screening')]));
        const { status, cache, body } = await get();
        expect(status).toBe(200);
        expect(cache).toBe('private, no-store');
        const row = { pageUrl: 'https://notion.example/page', submitted: '2026-12-23', interview: null, decision: null };
        expect(body.applications).toStrictEqual([
            { url: 'https://jobs.example/2', status: 'Screening', ...row },
            { url: 'https://jobs.example/1', status: 'Submitted', ...row },
        ]);
        expect(notion).toHaveBeenCalledTimes(2);
        expect(JSON.parse(notion.mock.calls[1][1].body)).toEqual({ page_size: 100, start_cursor: 'next' });
    });

    it('never calls Notion for anyone else', async () => {
        configure();
        auth.verifyUser.mockResolvedValue('someone-else');
        expect(await get()).toEqual({ status: 200, cache: 'private, no-store', body: { applications: null } });
        expect(notion).not.toHaveBeenCalled();
    });

    it.each(['NOTION_TOKEN', 'NOTION_APPLICATIONS_DATABASE_ID', 'NOTION_OWNER_USER_ID'])('is off without %s', async name => {
        configure();
        vi.stubEnv(name, '');
        expect((await get()).body).toEqual({ applications: null });
        expect(notion).not.toHaveBeenCalled();
    });

    it('needs a signed-in user, and only reads', async () => {
        configure();
        expect((await get('POST')).status).toBe(405);
        auth.verifyUser.mockRejectedValue(new auth.AuthError('expired'));
        expect((await get()).status).toBe(401);
        expect(notion).not.toHaveBeenCalled();
    });

    it("keeps Notion's errors and the token out of the reply and the log", async () => {
        configure();
        notion.mockResolvedValueOnce(answer([page('https://jobs.example/1')], 'next'))
            .mockResolvedValueOnce(new Response('{"message":"made-up-database not shared"}', { status: 404 }));
        const { status, body } = await get();
        expect(status).toBe(500);
        expect(body).toEqual({ error: 'Unable to load your applications. Please try again.' });
        expect(logged.mock.calls).toEqual([['Applications API error:', 'Notion answered 404']]);
    });

    it('logs no more than the kind of any other error, which can quote the token', async () => {
        configure();
        notion.mockRejectedValue(new TypeError('"Bearer made-up-token" is an invalid header value'));
        const { status, body } = await get();
        expect(status).toBe(500);
        expect(JSON.stringify([body, logged.mock.calls])).not.toContain('made-up-token');
        expect(logged.mock.calls).toEqual([['Applications API error:', 'TypeError']]);
    });
});

describe('matching posting links', () => {
    const row = (url: string, status = 'Submitted', submitted: string | null = null): NotionApplication =>
        ({ url, status, submitted, pageUrl: 'https://notion.example/page', interview: null, decision: null });

    it('keeps postings that differ only in the query apart', () => {
        const find = applicationFinder([row('https://jobs.example/view?jobId=1001', 'Submitted'), row('https://jobs.example/view?jobId=1002', 'Interview')]);
        expect(find('https://jobs.example/view?jobId=1002')?.status).toBe('Interview');
        expect(find('https://jobs.example/view?jobId=1001')?.status).toBe('Submitted');
        expect(find('https://jobs.example/view?jobId=1003')).toBeUndefined();
        expect(find('https://jobs.example/view')).toBeUndefined();
    });

    it.each([
        '  https://jobs.example/a%20role?team=x&id=1  ',
        'https://JOBS.Example/a%20role/?team=x&id=1',
        'https://jobs.example/a role?id=1&team=x#apply',
        'https://jobs.example/a%20r%6Fle?utm_source=mail&id=1&team=x&UTM_medium=y',
    ])('matches %s', link => {
        expect(normalizeLink(link)).toBe(normalizeLink('https://jobs.example/a%20role?id=1&team=x'));
    });

    it.each([
        ['https://jobs.example/a%2Fb', 'https://jobs.example/a/b'],
        ['https://jobs.example/?q=a%26b', 'https://jobs.example/?q=a&b'],
        ['https://jobs.example/?q=a%2Bb', 'https://jobs.example/?q=a+b'],
        ['https://jobs.example/?id=A', 'https://jobs.example/?id=a'],
        ['https://jobs.example/?id=%E9', 'https://jobs.example/?id=%E8'],
        ['https://jobs.example/?id=1&id=2', 'https://jobs.example/?id=2&id=1'],
        ['https://jobs.example/#/job/1', 'https://jobs.example/#/job/2'],
    ])('keeps %s and %s apart', (one, other) => {
        expect(normalizeLink(one)).not.toBe(normalizeLink(other));
    });

    it('takes the first row for a link, and never matches a missing or odd one', () => {
        const find = applicationFinder([row('https://jobs.example/1', 'Interview'), row('https://jobs.example/1/', 'Submitted'), row('not a link'), row('')]);
        expect(find('https://jobs.example/1')?.status).toBe('Interview');
        for (const link of [undefined, null, '', 'not a link', 'mailto:a@jobs.example']) expect(find(link)).toBeUndefined();
    });

    it('groups statuses, keeping its own for processing and for a word it does not know', () => {
        const groups = {
            saved: ['Not started', 'Future', 'Next'], applied: ['Submitted', 'Contacted'], interview: ['Interview', 'Screening'],
            offer: ['Current', 'Ended'], rejected: ['Unsuccessful', 'Withdrawn', 'Expired'],
        };
        for (const [group, words] of Object.entries(groups)) {
            for (const word of words) expect(effectiveStatus('saved', row('', word))).toBe(group);
        }
        expect(effectiveStatus('error', row('', 'Submitted'))).toBe('error');
        expect(effectiveStatus('applied', row('', 'Someday'))).toBe('applied');
        expect(effectiveStatus('applied', undefined)).toBe('applied');
    });

    it('does not count a posting that expired or was dropped before applying', () => {
        for (const word of ['Expired', 'Withdrawn']) {
            expect(hasApplied('saved', row('', word))).toBe(false);
            expect(hasApplied('saved', row('', word, '2026-01-05'))).toBe(true);
        }
        expect(hasApplied('saved', row('', 'Unsuccessful'))).toBe(true);
        expect(hasApplied('applied', row('', 'Future'))).toBe(false);
    });
});
