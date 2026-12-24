import { authClient, getAccessToken } from '../lib/auth-client';
import { Vault } from './storage/storageCore';
import { startSigningOut } from './storage/browserData';
import { withTimeout } from '../utils/promiseUtils';

// The app's own browser keys. `jobfit_*` is left out: it holds encryption seeds and API keys.
const APP_KEY = /^(navigator[_:]|NAVIGATOR_|onboarding_state$|nav_device_id$|skillQuestions_cache)/;
const VAULT_VALUE = /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/;
const SECURE_DB = 'JobFitSecureStorage';

async function request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await getAccessToken();
    if (!token) throw new Error('Please sign in again.');
    const res = await fetch(path, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? 'Unable to complete request. Please try again.');
    }
    return res;
}

async function readValue(key: string, raw: string): Promise<unknown> {
    // getSecure rewrites plain JSON as encrypted, so only hand it encrypted values.
    if (VAULT_VALUE.test(raw)) return await Vault.getSecure(key) ?? raw;
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

/** What this browser holds, such as settings and anything not yet synced. */
async function readBrowserData(): Promise<Record<string, unknown>> {
    const data: Record<string, unknown> = {};
    for (const key of Object.keys(localStorage).filter(k => APP_KEY.test(k))) {
        const raw = localStorage.getItem(key);
        if (raw !== null) data[key] = await readValue(key, raw);
    }
    const pending = sessionStorage.getItem('pending_user_meta');
    if (pending !== null) data.pending_user_meta = await readValue('pending_user_meta', pending);
    return data;
}

/** Fetches every page before saving, so a failure never leaves a partial file. */
export async function exportMyData(): Promise<void> {
    const database: Record<string, unknown[]> = {};
    let cursor: string | null = null;
    do {
        const res: Response = await request(`/api/account${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
        const page = await res.json() as { tables: Record<string, unknown[]>; next: string | null };
        for (const [name, rows] of Object.entries(page.tables)) {
            database[name] = (database[name] ?? []).concat(rows);
        }
        cursor = page.next;
    } while (cursor);

    const exportedAt = new Date().toISOString();
    const file = JSON.stringify({ exportedAt, account: database, thisBrowser: await readBrowserData() }, null, 2);
    const url = URL.createObjectURL(new Blob([file], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `navigator-data-${exportedAt.slice(0, 10)}.json`;
    link.click();
    // Revoking straight away can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function deleteMyAccount(): Promise<void> {
    await request('/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) });
    startSigningOut();
    // The auth server may refuse: the account it would sign out no longer exists.
    await withTimeout(authClient.signOut(), 5000).catch(() => {});
    // Last, so nothing still running can write data back.
    localStorage.clear();
    sessionStorage.clear();
    // Not awaited: an open connection delays this until the page reloads.
    indexedDB.deleteDatabase?.(SECURE_DB);
}
