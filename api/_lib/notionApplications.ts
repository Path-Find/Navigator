// Application statuses and dates for the one account that keeps them in a Notion database.
// Shared by api/applications.ts, the MCP server and the app, so it has no imports and reads no
// environment of its own. Notion is the source of truth for these: never save them to the database.

export interface NotionApplication {
    /** The posting link, which is how a row is matched to a job. */
    url: string;
    /** The Notion page. */
    pageUrl: string;
    /** Notion's own word for it. */
    status: string;
    /** Calendar dates, YYYY-MM-DD. */
    submitted: string | null;
    interview: string | null;
    decision: string | null;
}

export interface NotionConfig {
    token: string;
    databaseId: string;
    ownerId: string;
}

/** Null unless all three variables are set. */
export const notionConfig = (env: Record<string, string | undefined>): NotionConfig | null => {
    const token = env.NOTION_TOKEN?.trim();
    const databaseId = env.NOTION_APPLICATIONS_DATABASE_ID?.trim();
    const ownerId = env.NOTION_OWNER_USER_ID?.trim();
    return token && databaseId && ownerId ? { token, databaseId, ownerId } : null;
};

export type StatusGroup = 'saved' | 'applied' | 'interview' | 'offer' | 'rejected';

const GROUPS = new Map<string, StatusGroup>([
    ['Not started', 'saved'], ['Future', 'saved'], ['Next', 'saved'],
    ['Submitted', 'applied'], ['Contacted', 'applied'],
    ['Interview', 'interview'], ['Screening', 'interview'],
    ['Current', 'offer'], ['Ended', 'offer'],
    ['Unsuccessful', 'rejected'], ['Withdrawn', 'rejected'], ['Expired', 'rejected'],
]);

/** Statuses that describe Navigator's own work on a job, which Notion knows nothing about. */
const NAVIGATOR_ONLY = new Set(['feed', 'analyzing', 'error']);

export const usesNotionStatus = (stored: string | null | undefined, application?: NotionApplication): application is NotionApplication =>
    Boolean(application) && !NAVIGATOR_ONLY.has(stored ?? '');

/** The status to filter and count a job by. A word with no group here keeps Navigator's own. */
export const effectiveStatus = <T extends string | null | undefined>(stored: T, application?: NotionApplication): T | StatusGroup =>
    usesNotionStatus(stored, application) ? GROUPS.get(application.status) ?? stored : stored;

/** Whether the user really applied: a posting can expire or be dropped without that. */
export const hasApplied = (stored: string | null | undefined, application?: NotionApplication): boolean => {
    if (application && !application.submitted && (application.status === 'Expired' || application.status === 'Withdrawn')) return false;
    return ['applied', 'interview', 'offer', 'rejected', 'ghosted'].includes(effectiveStatus(stored, application) ?? '');
};

/** One part of a link with its percent-encoding written one way. */
const recode = (part: string): string => {
    try {
        return encodeURIComponent(decodeURIComponent(part));
    } catch {
        // Not valid encoding: leave it as written rather than guess.
        return part;
    }
};

/**
 * A posting link with only the differences that can't change which posting it is removed. The query
 * stays: many job boards name the posting there. Null for anything that isn't a web link.
 */
export const normalizeLink = (link: string | null | undefined): string | null => {
    let url: URL;
    try {
        url = new URL((link ?? '').trim());
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const path = url.pathname.split('/').map(recode).join('/').replace(/\/+$/, '');
    const query = url.search.slice(1).split('&').filter(Boolean)
        .map(pair => {
            const at = pair.indexOf('=');
            const [key, value] = at < 0 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
            // In a query, "+" means a space.
            return [recode(key.replace(/\+/g, '%20')), recode(value.replace(/\+/g, '%20'))];
        })
        .filter(([key]) => !/^utm_/i.test(key))
        // A stable sort by name, so a repeated parameter keeps its own order.
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => `${key}=${value}`)
        .join('&');
    // A hash that is a route ("#/jobs/2") names the page on some sites; any other is a spot on it.
    const route = /^#!?\//.test(url.hash) ? url.hash : '';
    return `${url.protocol}//${url.host}${path}${query ? `?${query}` : ''}${route}`;
};

/** Looks rows up by posting link. The list comes newest edit first, so the first row for a link wins. */
export const applicationFinder = (applications: NotionApplication[]) => {
    const byLink = new Map<string, NotionApplication>();
    for (const application of applications) {
        const link = normalizeLink(application.url);
        if (link && !byLink.has(link)) byLink.set(link, application);
    }
    return (jobUrl: string | null | undefined): NotionApplication | undefined => {
        const link = normalizeLink(jobUrl);
        return link ? byLink.get(link) : undefined;
    };
};

interface NotionDate { date?: { start?: string | null } | null }
interface NotionPage {
    url?: string;
    last_edited_time?: string;
    archived?: boolean;
    in_trash?: boolean;
    properties?: {
        URL?: { url?: string | null };
        Status?: { status?: { name?: string } | null };
        Submitted?: NotionDate;
        Interview?: NotionDate;
        Decision?: NotionDate;
    };
}

/** Notion may send a time too; only the day written there is meant. */
const day = (property?: NotionDate): string | null => property?.date?.start?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;

const toApplication = (page: NotionPage): NotionApplication | null => {
    const url = page.properties?.URL?.url?.trim();
    const status = page.properties?.Status?.status?.name;
    if (page.archived || page.in_trash || !url || !status || !page.url?.startsWith('https://')) return null;
    return {
        url,
        pageUrl: page.url,
        status,
        submitted: day(page.properties?.Submitted),
        interview: day(page.properties?.Interview),
        decision: day(page.properties?.Decision),
    };
};

/** What may be logged about a failure: other errors can quote a header, and so the token. */
export const describeFailure = (error: unknown): string => {
    if (!(error instanceof Error)) return 'unknown error';
    return /^Notion answered \d{3}$/.test(error.message) ? error.message : error.name;
};

/** Every row with a posting link, newest edit first. Throws if Notion can't be read in full. */
export const fetchNotionApplications = async ({ token, databaseId }: NotionConfig): Promise<NotionApplication[]> => {
    const pages: NotionPage[] = [];
    let cursor: string | undefined;
    do {
        const response = await fetch(`https://api.notion.com/v1/databases/${encodeURIComponent(databaseId)}/query`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
            body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
            signal: AbortSignal.timeout(8000),
        });
        // Only the status code: Notion's message can name the database.
        if (!response.ok) throw new Error(`Notion answered ${response.status}`);
        const body = await response.json() as { results: NotionPage[]; has_more?: boolean; next_cursor?: string | null };
        pages.push(...body.results);
        cursor = body.has_more ? body.next_cursor ?? undefined : undefined;
    } while (cursor);
    return pages
        .sort((a, b) => (b.last_edited_time ?? '').localeCompare(a.last_edited_time ?? ''))
        .flatMap(page => toApplication(page) ?? []);
};
