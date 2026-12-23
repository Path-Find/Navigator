import type { NotionApplication } from '../../api/_lib/notionApplications';
import { getAccessToken } from '../lib/auth-client';

/** Null when this account keeps no statuses in Notion, or they can't be read: Navigator's own are then used. */
export async function loadNotionApplications(): Promise<NotionApplication[] | null> {
    try {
        const token = await getAccessToken();
        if (!token) return null;
        const response = await fetch('/api/applications', { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error(`Request failed (${response.status})`);
        const { applications } = await response.json() as { applications?: NotionApplication[] | null };
        return Array.isArray(applications) ? applications : null;
    } catch (error) {
        console.error('Could not load application statuses:', error);
        return null;
    }
}
