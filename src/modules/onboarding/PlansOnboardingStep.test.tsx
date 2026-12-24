import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: null }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showSuccess: vi.fn() }) }));
vi.mock('../../services/paymentService', () => ({ paymentService: {} }));

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Goes through the real sign-in library, because it decides which field becomes the account's name.
it('sends the name typed during onboarding as the name of the new account', async () => {
    const sent: { url: string; body: string }[] = [];
    vi.stubEnv('VITE_NEON_AUTH_URL', 'http://localhost/auth');
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
        sent.push({ url: String(url), body: String(init?.body) });
        return new Response(JSON.stringify(String(url).includes('check-user-exists') ? { exists: true } : null), { headers: { 'content-type': 'application/json' } });
    }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { PlansOnboardingStep } = await import('./PlansOnboardingStep');
    render(<PlansOnboardingStep onNext={vi.fn()} applicationName=" Sam Lee " selectedJourneys={['student']} />);
    fireEvent.change(screen.getByPlaceholderText('Email address'), { target: { value: 'sam@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Create password'), { target: { value: 'made-up-pass1' } });
    fireEvent.click(screen.getByText('Select Free'));
    await waitFor(() => expect(sent.some(({ url }) => url.includes('/sign-up/email'))).toBe(true), { timeout: 10_000 });
    expect(JSON.parse(sent.find(({ url }) => url.includes('/sign-up/email'))!.body)).toMatchObject({ email: 'sam@example.com', name: 'Sam Lee' });
}, 30_000); // Loading the library is slow on a busy machine.
