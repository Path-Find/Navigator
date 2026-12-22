import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/auth-client', () => ({ authClient: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } }));
import { getScrapeErrorMessage, ScraperService, withScheme } from './scraperService';

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status }));
const url = 'https://jobs.example/1';
const failTimes = async (n: number, target = url) => {
    for (let i = 0; i < n; i++) await ScraperService.scrapeJobContent(target).catch(() => {});
};

describe('ScraperService', () => {
    beforeEach(() => {
        localStorage.clear();
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('should return an empty feed', async () => {
        expect(await ScraperService.getFeed()).toHaveLength(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stops trying a site that keeps failing', async () => {
        reply(400, { error: 'Unable to process this job page.' });
        await failTimes(5);
        expect(ScraperService.isUrlScrapable(url)).toBe(false);
    });

    it.each([[401, { error: 'expired' }], [429, { error: 'Limit Reached', reason: 'daily_limit_reached' }], [500, {}]])(
        'does not blame the site for a %s', async (status, body) => {
            reply(status, body);
            await failTimes(6);
            expect(ScraperService.isUrlScrapable(url)).toBe(true);
        });

    it('does not blame the site when offline', async () => {
        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
        await failTimes(6);
        expect(ScraperService.isUrlScrapable(url)).toBe(true);
    });

    it('only treats real matches as JavaScript-only sites', async () => {
        reply(200, { text: 'x'.repeat(100) });
        await expect(ScraperService.scrapeJobContent('https://clever.co/jobs')).resolves.toHaveLength(100);
        await expect(ScraperService.scrapeJobContent('https://jobs.lever.co/a')).rejects.toThrow("can't be read automatically");
    });

    it('explains limits and expired sessions', async () => {
        reply(429, { error: 'Limit Reached', reason: 'daily_limit_reached' });
        expect(getScrapeErrorMessage(await ScraperService.scrapeJobContent(url).catch(e => e))).toContain('daily limit');
        reply(401, { error: 'Your session has expired. Please sign in again.' });
        expect(getScrapeErrorMessage(await ScraperService.scrapeJobContent(url).catch(e => e))).toContain('sign in again');
        reply(400, { error: 'Unable to process this job page.' });
        expect(getScrapeErrorMessage(await ScraperService.scrapeJobContent(url).catch(e => e))).toContain("couldn't reach");
    });
});

it.each([
    ['jobs.example/1', 'https://jobs.example/1'],
    ['http://jobs.example/1', 'http://jobs.example/1'],
    ['Planner. Apply now', 'Planner. Apply now'],
    ['planner', 'planner'],
])('withScheme(%s)', (input, out) => { expect(withScheme(input)).toBe(out); });
