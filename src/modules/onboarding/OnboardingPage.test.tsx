import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ updateProfile: vi.fn(), navigate: vi.fn(), showError: vi.fn(), user: null as { id: string } | null }));
vi.mock('react-router', () => ({ useNavigate: () => mocks.navigate, useSearchParams: () => [params] }));
vi.mock('../resume/context/ResumeContext', () => ({ useResumeContext: () => ({ resumes: [] }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: mocks.user, updateProfile: mocks.updateProfile }) }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getUser: async () => ({ data: { user: null } }) }, getAccessToken: async () => null }));
vi.mock('./PlansOnboardingStep', () => ({ PlansOnboardingStep: () => null }));
vi.mock('../../utils/localStorage', () => ({
    LocalStorage: { get: () => JSON.stringify({ applicationName: ' Sam Lee ', selectedJourneys: ['student'] }), set: vi.fn(), remove: vi.fn() },
}));
const params = new URLSearchParams('success=true');

import { OnboardingPage } from './OnboardingPage';

beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); mocks.user = { id: 'sam' }; vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { vi.useRealTimers(); });

const finish = async () => {
    render(<OnboardingPage />);
    await act(async () => { fireEvent.click(await screen.findByText('Launch Navigator')); });
    await act(() => vi.advanceTimersByTimeAsync(1000));
};

it('saves the name and journey to the account', async () => {
    mocks.updateProfile.mockResolvedValue(undefined);
    await finish();
    expect(mocks.updateProfile).toHaveBeenCalledWith({ journey: 'student', full_name: 'Sam Lee' });
    expect(mocks.navigate).toHaveBeenCalled();
    expect(mocks.showError).not.toHaveBeenCalled();
});

it('says so on the home page when the name could not be saved', async () => {
    mocks.updateProfile.mockRejectedValue(new Error('offline'));
    await finish();
    expect(mocks.navigate).toHaveBeenCalled();
    expect(mocks.showError).toHaveBeenCalledWith('Failed to save name.');
});

it('keeps the name for the next sign-in only when nobody is signed in yet', async () => {
    mocks.updateProfile.mockResolvedValue(undefined);
    await finish();
    expect(sessionStorage.getItem('pending_user_meta')).toBeNull();
    cleanup();
    mocks.user = null;
    await finish();
    expect(JSON.parse(sessionStorage.getItem('pending_user_meta')!)).toMatchObject({ applicationName: ' Sam Lee ' });
});
