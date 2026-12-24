import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';

const mocks = vi.hoisted(() => ({
    user: { id: 'me', email: 'me@example.com' } as { id: string; email: string } | null,
    fullName: '',
    updateProfile: vi.fn(),
    showError: vi.fn(),
    signOut: vi.fn(),
}));

vi.mock('../../contexts/UserContext', () => ({
    useUser: () => ({ user: mocks.user, userTier: 'free', fullName: mocks.fullName, updateProfile: mocks.updateProfile }),
}));
vi.mock('../job/context/JobContext', () => ({ useJobContext: () => ({ usageStats: null }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showInfo: vi.fn(), showError: mocks.showError }) }));
vi.mock('../../lib/auth-client', () => ({
    authClient: { signOut: mocks.signOut, getSession: vi.fn() },
    getAccessToken: async () => 'token',
}));
vi.mock('../../services/storage/storageCore', () => ({ Vault: { getSecure: async () => ({ program: 'Planning' }) } }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../../components/common/SharedPageLayout', () => ({ SharedPageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('../../components/ui/PageHeader', () => ({ PageHeader: () => null }));

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const request = vi.fn();
const store = new Map<string, string>();

const openDialog = () => fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
const confirm = () => screen.getByRole('button', { name: 'Delete my account' });
const type = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Type DELETE to confirm' }), { target: { value } });

beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = { id: 'me', email: 'me@example.com' };
    mocks.fullName = '';
    mocks.signOut.mockResolvedValue({ error: null });
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('location', { href: '/settings' });
    // Behaves like real storage, including Object.keys() listing what is stored.
    const storage = new Proxy({
        getItem: (key: string) => store.get(key) ?? null,
        clear: vi.fn(() => store.clear()),
    }, {
        ownKeys: () => [...store.keys()],
        getOwnPropertyDescriptor: (target, key) => store.has(key as string)
            ? { enumerable: true, configurable: true }
            : Reflect.getOwnPropertyDescriptor(target, key),
    });
    vi.stubGlobal('localStorage', storage);
    store.clear();
    store.set('NAVIGATOR_TRANSCRIPT_CACHE', 'aXY=:Y2lwaGVy');
    store.set('navigator_theme', 'dark');
    store.set('jobfit_vault_seed', 'seed-secret');
});

describe('the name box', () => {
    const box = () => screen.getByPlaceholderText('Used to sign your cover letters');
    const typeName = (value: string) => { fireEvent.change(box(), { target: { value } }); fireEvent.blur(box()); };

    it('keeps what was typed when saving fails, and saves it on the next try', async () => {
        mocks.fullName = 'Sam Lee';
        const page = render(<SettingsPage />);
        // Like the real one: shows the new name right away and puts the old one back when saving fails.
        const show = (name: string) => { mocks.fullName = name; page.rerender(<SettingsPage />); };
        mocks.updateProfile.mockImplementationOnce(async ({ full_name }) => {
            show(full_name);
            await Promise.resolve();
            show('Sam Lee');
            throw new Error('offline');
        });
        typeName('Sam Park');
        await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith('Failed to save name.'));
        expect(box()).toHaveValue('Sam Park');

        mocks.updateProfile.mockImplementationOnce(async ({ full_name }) => show(full_name));
        fireEvent.blur(box());
        await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledTimes(2));
        expect(mocks.updateProfile).toHaveBeenLastCalledWith({ full_name: 'Sam Park' });
        expect(box()).toHaveValue('Sam Park');
    });

    it.each(['before', 'after'])('tries again when the page is left %s the save fails', async (left) => {
        mocks.fullName = 'Sam Lee';
        const page = render(<SettingsPage />);
        let fail: (reason: Error) => void = () => {};
        mocks.updateProfile.mockImplementationOnce(async ({ full_name }) => {
            // Like the real one: the new name shows right away.
            mocks.fullName = full_name;
            page.rerender(<SettingsPage />);
            await new Promise((_, reject) => { fail = reject; });
        }).mockResolvedValue(undefined);
        typeName('Sam Park');
        await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledOnce());
        if (left === 'before') page.unmount();
        fail(new Error('offline'));
        await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith('Failed to save name.'));
        if (left === 'after') page.unmount();
        await waitFor(() => expect(mocks.updateProfile).toHaveBeenCalledTimes(2));
        expect(mocks.updateProfile).toHaveBeenLastCalledWith({ full_name: 'Sam Park' });
    });

    it('asks before leaving the page while the name is unsaved', async () => {
        const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
        mocks.updateProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
        render(<SettingsPage />);
        expect(asks()).toBe(false);
        typeName('Sam Park');
        await waitFor(() => expect(mocks.showError).toHaveBeenCalled());
        expect(asks()).toBe(true);
        fireEvent.blur(box());
        await waitFor(() => expect(asks()).toBe(false));
    });
});

describe('account settings', () => {
    it('offers neither action when signed out', () => {
        mocks.user = null;
        render(<SettingsPage />);
        expect(screen.queryByRole('button', { name: 'Export my data' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Delete my account' })).toBeNull();
    });

    it('deletes only once DELETE is typed, then clears the browser and goes home', async () => {
        request.mockResolvedValue(json({ success: true }));
        mocks.signOut.mockRejectedValue(new Error('User not found'));
        render(<SettingsPage />);
        openDialog();
        expect(screen.getByRole('dialog', { name: 'Delete my account' })).toBeTruthy();
        type('delete');
        expect(confirm()).toHaveProperty('disabled', true);
        type('DELETE');
        fireEvent.click(confirm());

        await waitFor(() => expect(window.location.href).toBe('/'));
        expect(request).toHaveBeenCalledWith('/api/account', expect.objectContaining({ method: 'DELETE', body: '{"confirm":"DELETE"}' }));
        expect(store.size).toBe(0);
        expect(mocks.signOut).toHaveBeenCalled();
        expect(mocks.showError).not.toHaveBeenCalled();
    });

    it('keeps them signed in with nothing cleared when deleting fails', async () => {
        request.mockResolvedValue(json({ error: 'Unable to delete your account. Please try again.' }, 500));
        render(<SettingsPage />);
        openDialog();
        type('DELETE');
        fireEvent.click(confirm());

        await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith('Unable to delete your account. Please try again.'));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(store.size).toBe(3);
        expect(mocks.signOut).not.toHaveBeenCalled();
        expect(window.location.href).toBe('/settings');
    });

    it('closes on Cancel and on Escape without sending anything', () => {
        render(<SettingsPage />);
        openDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        openDialog();
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(request).not.toHaveBeenCalled();
    });

    it('saves one file from every page, with browser-only data and no seeds', async () => {
        request
            .mockResolvedValueOnce(json({ tables: { logs: [{ id: 1 }] }, next: 'more' }))
            .mockResolvedValueOnce(json({ tables: { logs: [{ id: 2 }] }, next: null }));
        const saved: Blob[] = [];
        URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return 'blob:export'; });
        URL.revokeObjectURL = vi.fn();
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<SettingsPage />);
        fireEvent.click(screen.getByRole('button', { name: 'Export my data' }));

        await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
        expect(request.mock.calls[1][0]).toBe('/api/account?cursor=more');
        const text = await new Promise<string>(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.readAsText(saved[0]);
        });
        const file = JSON.parse(text);
        expect(file.account.logs).toEqual([{ id: 1 }, { id: 2 }]);
        expect(file.thisBrowser).toEqual({ NAVIGATOR_TRANSCRIPT_CACHE: { program: 'Planning' }, navigator_theme: 'dark' });
        click.mockRestore();
    });

    it('saves nothing and says so when a page fails', async () => {
        request
            .mockResolvedValueOnce(json({ tables: {}, next: 'more' }))
            .mockResolvedValueOnce(json({ error: 'Unable to export your data. Please try again.' }, 500));
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        render(<SettingsPage />);
        fireEvent.click(screen.getByRole('button', { name: 'Export my data' }));

        await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith('Unable to export your data. Please try again.'));
        expect(click).not.toHaveBeenCalled();
        click.mockRestore();
    });
});
