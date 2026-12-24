import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectPage } from './ConnectPage';

const state = vi.hoisted(() => ({ user: null as { id: string } | null, openModal: vi.fn() }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: state.user, isLoading: false }) }));
vi.mock('../../contexts/ModalContext', () => ({ useModal: () => ({ openModal: state.openModal }) }));
vi.mock('../../lib/auth-client', () => ({ getAccessToken: async () => 'session' }));

const answer = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const details = { client: 'Claude', redirectUri: 'https://claude.ai/api/mcp/auth_callback' };
const decisions = () => vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string).decision);

beforeEach(() => {
    state.user = { id: 'me' };
    state.openModal.mockReset();
    vi.stubGlobal('fetch', vi.fn(async () => answer(details)));
});
afterEach(() => vi.unstubAllGlobals());

describe('ConnectPage', () => {
    it('asks a signed-out visitor to sign in and sends nothing', async () => {
        state.user = null;
        render(<ConnectPage />);
        await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
        expect(state.openModal).toHaveBeenCalledWith('AUTH', { authMode: 'sign-in' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('shows who is asking and where it leads, and approves only when pressed', async () => {
        render(<ConnectPage />);
        expect(await screen.findByText(details.redirectUri)).toBeInTheDocument();
        expect(screen.getByRole('heading')).toHaveTextContent('Connect Claude to Navigator');
        expect(decisions()).toEqual([undefined]);
        vi.mocked(fetch).mockResolvedValue(answer({}));
        await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
        await waitFor(() => expect(decisions()).toEqual([undefined, 'allow']));
    });

    it('says why a request was refused, with nothing to approve', async () => {
        vi.mocked(fetch).mockResolvedValue(answer({ error: 'not_allowed' }, 403));
        render(<ConnectPage />);
        expect(await screen.findByRole('alert')).toHaveTextContent("This Navigator account can't be connected.");
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('lets the user try again after losing the connection', async () => {
        render(<ConnectPage />);
        const allow = await screen.findByRole('button', { name: 'Allow' });
        vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await userEvent.click(allow);
        expect(await screen.findByRole('alert')).toHaveTextContent('Connection issue. Check your internet and try again.');
        await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
        expect(decisions()).toEqual([undefined, 'allow', 'allow']);
    });
});
