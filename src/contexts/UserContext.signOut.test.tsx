import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UserProvider, useUser } from './UserContext';
import { UserPreferencesProvider } from './UserPreferencesContext';
import { ToastProvider, useToast } from './ToastContext';
import { ERROR_MESSAGES } from '../utils/errorMessages';

const auth = vi.hoisted(() => ({ signOut: vi.fn(), session: null as unknown }));
vi.mock('../lib/auth-client', () => ({
    authClient: {
        getSession: async () => ({ data: { session: auth.session }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
        signOut: auth.signOut,
    },
    getAccessToken: async () => null,
}));
const sendUnsaved = vi.hoisted(() => vi.fn());
vi.mock('../services/storageService', () => ({ Storage: { sendUnsaved } }));
vi.mock('../utils/fingerprint', () => ({ getDeviceFingerprint: async () => 'device' }));

const JOBS = 'navigator_jobs_history';
const Page = () => {
    const user = useUser();
    const { toasts } = useToast();
    return <><p>{user.user ? 'Signed in' : 'Signed out'}</p><button onClick={user.signOut}>Sign out</button>{toasts.map(toast => <p key={toast.id} role="alert">{toast.message}</p>)}</>;
};
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 30); }));
const signOut = async () => { fireEvent.click(screen.getByRole('button')); await settle(); };
const open = async () => {
    render(<ToastProvider><UserPreferencesProvider><UserProvider><Page /></UserProvider></UserPreferencesProvider></ToastProvider>);
    await waitFor(() => screen.getByText('Signed in'));
};

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(JOBS, 'jobs');
    localStorage.setItem('jobfit_vault_seed', 'seed');
    vi.stubGlobal('location', { href: '/jobs', reload: vi.fn() });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    auth.session = { user: { id: 'sam' } };
    sendUnsaved.mockReset().mockResolvedValue(null);
    auth.signOut.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("clears this browser's data only once signing out has worked", async () => {
    auth.signOut.mockImplementation(async () => { expect(localStorage.getItem(JOBS)).toBe('jobs'); return { error: null }; });
    await open();
    await signOut();
    expect(auth.signOut).toHaveBeenCalledOnce();
    expect(localStorage.getItem(JOBS)).toBeNull();
    expect(window.location.href).toBe('/');
});

it.each([
    ['is refused', () => Promise.resolve({ error: new Error('internal error') })],
    ['cannot reach the server', () => Promise.reject(new Error('Failed to fetch'))],
])('keeps everything readable when signing out %s', async (_name, answer) => {
    auth.signOut.mockImplementation(answer);
    await open();
    await signOut();
    expect(screen.getByRole('alert').textContent).toBe(ERROR_MESSAGES.SIGN_OUT_FAILED);
    expect(localStorage.getItem(JOBS)).toBe('jobs');
    expect(localStorage.getItem('jobfit_vault_seed')).toBe('seed');
    expect(localStorage.getItem('jobfit_signing_out')).toBeNull();
    expect(window.location.href).toBe('/jobs');
});

it('leaves a note to clear the data if the page closes before signing out finishes', async () => {
    let finish: (answer: { error: null }) => void = () => {};
    auth.signOut.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await open();
    await signOut();
    expect(auth.signOut).toHaveBeenCalled();
    expect(localStorage.getItem('jobfit_signing_out')).toBe('true');
    await signOut();
    expect(auth.signOut).toHaveBeenCalledOnce();
    finish({ error: null });
    await settle();
});

const unsavedJob = { what: 'Planner at Example Works', isJob: true };

it('does not sign out while a change cannot be saved, and names the job', async () => {
    sendUnsaved.mockResolvedValue({ ...unsavedJob, signedIn: true });
    await open();
    await signOut();
    expect(screen.getByRole('alert').textContent).toMatch(/^You're still signed in, because changes to Planner at Example Works/);
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(JOBS)).toBe('jobs');
});

it('keeps unsaved changes for signing in again when the session had already ended', async () => {
    sendUnsaved.mockResolvedValue({ ...unsavedJob, signedIn: false });
    await open();
    await signOut();
    expect((await screen.findByRole('alert')).textContent).toBe(ERROR_MESSAGES.SESSION_ENDED_UNSAVED);
    screen.getByText('Signed out');
    expect(localStorage.getItem(JOBS)).toBe('jobs');
    expect(localStorage.getItem('jobfit_signing_out')).toBeNull();
});

it('stays signed in with unsaved changes when offline, where the session cannot be read either', async () => {
    sendUnsaved.mockResolvedValue({ ...unsavedJob, signedIn: false });
    auth.signOut.mockRejectedValue(new Error('Failed to fetch'));
    await open();
    await signOut();
    expect(screen.getByRole('alert').textContent).toMatch(/^You're still signed in, because changes to/);
    screen.getByText('Signed in');
    expect(localStorage.getItem(JOBS)).toBe('jobs');
});

it.each([[true, /^You're still signed in, because changes to your resume/], [false, ERROR_MESSAGES.SESSION_UNCONFIRMED]])('never leaves behind edits that are only on screen (session still valid: %s)', async (signedIn, message) => {
    sendUnsaved.mockResolvedValue({ what: 'your resume', isJob: false, signedIn, onlyOnScreen: true });
    await open();
    await signOut();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    screen.getByText('Signed in');
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(JOBS)).toBe('jobs');
});

it('lets the made-up test user sign out without an account to save to', async () => {
    localStorage.setItem('navigator_test_user', 'true');
    auth.session = null;
    await open();
    await signOut();
    expect(sendUnsaved).not.toHaveBeenCalled();
    expect(localStorage.getItem('navigator_test_user')).toBeNull();
});
