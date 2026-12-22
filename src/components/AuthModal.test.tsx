import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthModal } from './AuthModal';

vi.mock('../lib/auth-client', () => ({ authClient: {} }));
vi.mock('../contexts/UserContext', () => ({ useUser: () => ({ refreshUser: vi.fn() }) }));

const submitEmail = () => {
    render(<AuthModal isOpen onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('you@email.com'), { target: { value: 'new@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
};

afterEach(() => vi.unstubAllGlobals());

it('shows a connection failure on the email step', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    submitEmail();
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection issue');
});

it('lets someone without an account join the waitlist', async () => {
    const fetch = vi.fn(async (url: string) => Response.json(url.includes('check-user') ? { exists: false } : { success: true }));
    vi.stubGlobal('fetch', fetch);
    submitEmail();
    fireEvent.click(await screen.findByRole('button', { name: 'Join the Waitlist' }));
    expect(await screen.findByText("You're on the list!")).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith('/api/join-waitlist', expect.objectContaining({ method: 'POST' }));
});
