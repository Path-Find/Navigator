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
    let finish = (_answer: { error: null }) => {};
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
