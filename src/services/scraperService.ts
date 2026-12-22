import { authClient } from '../lib/auth-client';
import type { JobFeedItem } from '../types';
import { LocalStorage } from '../utils/localStorage';
import { getUserFriendlyError } from '../utils/errorMessages';
import { CONTENT_VALIDATION, STORAGE_KEYS } from '../constants';

// Domains that render entirely via JavaScript — server-side scraping always returns an empty shell
const KNOWN_JS_ONLY_DOMAINS = [
    'oraclecloud.com',
    'myworkday.com',
    'workday.com',
    'taleo.net',
    'icims.com',
    'lever.co',
    'jobvite.com',
    'ultipro.com',
    'adp.com',
    'bamboohr.com',
    'smartrecruiters.com',
];

/** What to tell someone whose job link couldn't be read. */
export const getScrapeErrorMessage = (error: unknown): string => {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg === 'DOMAIN_BLOCKED') return 'This domain has a high failure rate for automatic scraping. Please paste the job description below.';
    if (msg.includes("can't be read automatically")) return msg;
    if (/sign in again/i.test(msg)) return 'Your session has expired. Please sign in again.';
    if (/_(limit_reached|limit|exceeded|unverified)$/i.test(msg)) return getUserFriendlyError(msg);
    if (msg.includes('403') || msg.includes('Forbidden')) return 'This site blocks automated access. Please paste the job description below.';
    if (msg.includes('timeout')) return 'The connection timed out. Please paste the job description below.';
    return "We couldn't reach that URL. Please paste the job description below.";
};

/** Adds the https:// people leave off when typing a link. */
export const withScheme = (input: string): string =>
    /^https?:\/\//i.test(input) || !input.includes('.') || /\s/.test(input) ? input : `https://${input}`;

export const ScraperService = {
    async getFeed(): Promise<JobFeedItem[]> {
        // Feed discovery source required
        return [];
    },

    isUrlScrapable(url: string): boolean {
        try {
            const hostname = new URL(url).hostname.replace('www.', '').toLowerCase();
            const rawStats = LocalStorage.get(STORAGE_KEYS.DOMAIN_RELIABILITY);
            const stats = rawStats ? JSON.parse(rawStats) : {};
            const domainStats = stats[hostname] as { f: number, t: number } | undefined;

            if (domainStats && domainStats.t >= CONTENT_VALIDATION.SCRAPE_MIN_ATTEMPTS) {
                const failureRate = domainStats.f / domainStats.t;
                return failureRate < CONTENT_VALIDATION.SCRAPE_FAILURE_THRESHOLD;
            }
            return true;
        } catch {
            return false;
        }
    },

    recordScrapeOutcome(url: string, success: boolean): void {
        try {
            const hostname = new URL(url).hostname.replace('www.', '').toLowerCase();
            const rawStats = LocalStorage.get(STORAGE_KEYS.DOMAIN_RELIABILITY);
            const stats = rawStats ? JSON.parse(rawStats) : ({} as Record<string, { f: number, t: number }>);

            if (!stats[hostname]) {
                stats[hostname] = { f: 0, t: 0 };
            }

            stats[hostname].t += 1;
            if (!success) {
                stats[hostname].f += 1;
            }

            LocalStorage.set(STORAGE_KEYS.DOMAIN_RELIABILITY, JSON.stringify(stats));
        } catch {
            // Silently fail if storage issues
        }
    },

    async scrapeJobContent(targetUrl: string): Promise<string> {
        try {
            const hostname = new URL(targetUrl).hostname.replace('www.', '').toLowerCase();
            if (KNOWN_JS_ONLY_DOMAINS.some(d => hostname === d || hostname.endsWith(`.${d}`))) {
                throw new Error("This site uses JavaScript to load job details and can't be read automatically. Please paste the job description below.");
            }
        } catch (e) {
            if (e instanceof Error && e.message.includes("can't be read")) throw e;
        }

        if (!this.isUrlScrapable(targetUrl)) {
            throw new Error("DOMAIN_BLOCKED");
        }

        // Only a page we couldn't read counts against its site. Being signed out,
        // offline or over a limit says nothing about the site.
        let siteFailed = false;

        // Use a Vercel Function for secure, server-side scraping
        try {
            const { data: { session } } = await authClient.getSession();
            if (!session) {
                throw new Error("Proxy Error: Authentication required. Please sign in again.");
            }

            const fnResponse = await fetch('/api/scrape-jobs', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ url: targetUrl, mode: 'text' }),
            });

            const data = await fnResponse.json().catch(() => ({}));

            if (!fnResponse.ok) {
                console.error("Function error:", data);
                siteFailed = fnResponse.status === 400;
                throw new Error(data?.reason || `Failed to scrape job content: ${data?.error || 'Unknown error'}`);
            }

            if (!data?.text || data.text.length < CONTENT_VALIDATION.MIN_SCRAPED_TEXT_LENGTH) {
                siteFailed = true;
                throw new Error("Scraped content is too short or empty. The job posting may not be accessible.");
            }

            this.recordScrapeOutcome(targetUrl, true);
            return data.text;
        } catch (error) {
            console.error("Job scraping failed:", error);
            if (siteFailed) this.recordScrapeOutcome(targetUrl, false);
            throw error instanceof Error ? error : new Error("Failed to scrape job content");
        }
    },
};
