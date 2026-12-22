import { withTimeout } from '../utils/promiseUtils';

const FAILED = 'Failed to join waitlist. Please try again.';

export const WaitlistService = {
    /** Works signed out: most people joining don't have an account yet. */
    async joinWaitlist(email: string, source: string = 'auth_modal'): Promise<{ success: boolean; error?: string }> {
        try {
            const res = await withTimeout(fetch('/api/join-waitlist', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, source }),
            }));
            const body = await res.json().catch(() => null) as { success?: boolean; error?: string } | null;
            if (res.ok && body?.success) return { success: true };
            return { success: false, error: body?.error || FAILED };
        } catch (err) {
            console.error('Failed to join waitlist:', err);
            return { success: false, error: FAILED };
        }
    },
};
