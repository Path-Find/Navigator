import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getSession: vi.fn(),
    listener: undefined as undefined | ((event: string, session: unknown) => void),
}));
vi.mock('./UserPreferencesContext', () => ({ useUserPreferences: () => ({ applyFromProfile: vi.fn(), setJourney: vi.fn() }) }));
vi.mock('./ToastContext', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('../services/storageService', () => ({ Storage: {} }));
vi.mock('../utils/fingerprint', () => ({ getDeviceFingerprint: () => new Promise(() => {}) }));
vi.mock('../lib/auth-client', () => ({
    authClient: {
        getSession: mocks.getSession,
        onAuthStateChange: (listener: typeof mocks.listener) => { mocks.listener = listener; return { data: { subscription: { unsubscribe: vi.fn() } } }; },
    },
    getAccessToken: async () => 'token',
}));

const KEY = 'pending_user_meta';
// The sign-in library gives an account's name back as `displayName`.
const session = (id: string, name?: string) => ({ user: { id, email: `${id}@example.com`, user_metadata: { displayName: name } } });
const reload = vi.fn();
let account: { full_name: string | null };
let patches: unknown[];
let patchWorks: boolean;

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const open = async (signedIn: unknown = null) => {
    mocks.getSession.mockImplementation(async () => ({ data: { session: await signedIn } }));
    // Each test is a freshly opened tab.
    vi.resetModules();
    const { UserProvider, useUser } = await import('./UserContext');
    const Name = () => <p>Name: {useUser().fullName ?? 'none'}</p>;
    render(<UserProvider><Name /></UserProvider>);
    await settle();
};
const signIn = async (next: unknown) => { act(() => mocks.listener!('SIGNED_IN', next)); await settle(); };

beforeEach(() => {
    localStorage.clear();
    sessionStorage.setItem(KEY, JSON.stringify({ applicationName: ' Sam Lee ', journey: 'student' }));
    account = { full_name: null };
    patches = [];
    patchWorks = true;
    reload.mockClear();
    vi.stubGlobal('location', { reload });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method !== 'PATCH') return { ok: true, json: async () => ({ profile: { ...account } }) };
        patches.push(JSON.parse(init.body as string));
        if (patchWorks) Object.assign(account, JSON.parse(init.body as string));
        return { ok: patchWorks, json: async () => ({ error: 'offline' }) };
    }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it('saves the name given while signed out once the person signs in, and only that once', async () => {
    await open();
    expect(patches).toEqual([]);
    await signIn(session('sam'));
    expect(patches).toEqual([{ full_name: 'Sam Lee' }]);
    expect(screen.getByText('Name: Sam Lee')).toBeInTheDocument();
    expect(sessionStorage.getItem(KEY)).toBeNull();
});

it.each([
    ['its profile', 'Samantha Lee', undefined],
    ['its sign-in', null, 'Samantha Lee'],
])('leaves a name the account already has in %s', async (_name, stored, metadata) => {
    account.full_name = stored;
    await open();
    await signIn(session('sam', metadata));
    expect(screen.getByText('Name: Samantha Lee')).toBeInTheDocument();
    expect(account.full_name).toBe('Samantha Lee');
    expect(sessionStorage.getItem(KEY)).toBeNull();
});

it('still saves a name given while the session was loading', async () => {
    sessionStorage.clear();
    let finish: (loaded: unknown) => void;
    await open(new Promise(resolve => { finish = resolve; }));
    sessionStorage.setItem(KEY, JSON.stringify({ applicationName: 'Sam Lee' }));
    finish!(session('sam'));
    await settle();
    expect(patches).toEqual([{ full_name: 'Sam Lee' }]);
});

it('tries again next time when the name could not be saved', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    patchWorks = false;
    await open(session('sam'));
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    patchWorks = true;
    await open(session('sam'));
    expect(account.full_name).toBe('Sam Lee');
    expect(sessionStorage.getItem(KEY)).toBeNull();
});

it("never gives the name to a different person than the browser's last", async () => {
    localStorage.setItem('jobfit_data_owner', 'sam');
    await open(session('robin'));
    expect(reload).toHaveBeenCalled();
    // The page as it comes back after that reload.
    await open(session('robin'));
    expect(patches).toEqual([]);
    expect(account.full_name).toBeNull();
});

it('forgets the name when another person signs in from another tab', async () => {
    account.full_name = 'Sam Lee';
    await open(session('sam'));
    sessionStorage.setItem(KEY, JSON.stringify({ applicationName: 'Sam Lee' }));
    localStorage.setItem('jobfit_data_owner', 'robin');
    account.full_name = null;
    await signIn(session('robin'));
    expect(reload).toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull();
});
