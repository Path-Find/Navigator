import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const profile = vi.hoisted(() => ({ saved: null as string | null, update: vi.fn() }));
const showError = vi.hoisted(() => vi.fn());
const getTranscript = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/UserContext', async () => {
    const { useState } = await import('react');
    // As the real one: shows the new value at once, and puts the old one back if saving fails.
    return {
        useUser: () => {
            const [coverLetterPreferences, set] = useState(profile.saved);
            const updateProfile = async (updates: { cover_letter_preferences: string | null }) => {
                const before = coverLetterPreferences;
                set(updates.cover_letter_preferences);
                try { await profile.update(updates.cover_letter_preferences); } catch (err) { set(before); throw err; }
            };
            return { journey: 'job-hunter', coverLetterPreferences, updateProfile };
        },
    };
});
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ showSuccess: vi.fn(), showError }) }));
const resumes = vi.hoisted(() => ({ resumes: [], handleUpdateResume: vi.fn(), isLoading: false }));
vi.mock('../../resume/context/ResumeContext', () => ({ useResumeContext: () => resumes }));
vi.mock('../../../services/storageService', () => ({ Storage: { getTranscript } }));

import { ERROR_MESSAGES } from '../../../utils/errorMessages';
import { CandidateProfileContextManager } from './CandidateProfileContextManager';

const box = () => screen.getByPlaceholderText(/^e.g. Keep letters concise/) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const leave = () => act(async () => { fireEvent.blur(box()); });

beforeEach(async () => {
    vi.clearAllMocks();
    profile.saved = null;
    getTranscript.mockResolvedValue(null);
    profile.update.mockResolvedValue(undefined);
});
const openPage = () => act(async () => render(<CandidateProfileContextManager />));
const open = openPage;

it('keeps the cover-letter style on screen when saving it fails, and tries again', async () => {
    await open();
    profile.update.mockRejectedValueOnce(new Error('offline'));
    type('Keep it short');
    await leave();
    expect(showError).toHaveBeenCalledWith('Failed to save cover-letter preferences.');
    expect(box().value).toBe('Keep it short');
    await leave();
    expect(profile.update.mock.calls).toEqual([['Keep it short'], ['Keep it short']]);
    expect(box().value).toBe('Keep it short');
});

it('keeps what was typed while an earlier save was still going, and saves that too', async () => {
    await open();
    let fail: (reason: Error) => void = () => {};
    profile.update.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    type('First');
    await leave();
    type('Second');
    await leave();
    await act(async () => { fail(new Error('offline')); });
    expect(box().value).toBe('Second');
    expect(profile.update).toHaveBeenLastCalledWith('Second');
});

it('saves only when something changed, and can be cleared', async () => {
    profile.saved = 'Keep it short';
    await open();
    await leave();
    expect(profile.update).not.toHaveBeenCalled();
    type('');
    await leave();
    expect(profile.update).toHaveBeenCalledWith(null);
    expect(box().value).toBe('');
});

it('asks before leaving the page while a change is unsaved', async () => {
    const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await open();
    expect(asks()).toBe(false);
    profile.update.mockRejectedValueOnce(new Error('offline'));
    type('Keep it short');
    expect(asks()).toBe(true);
    await leave();
    expect(asks()).toBe(true);
    await leave();
    expect(asks()).toBe(false);
    fireEvent.change(screen.getByPlaceholderText('e.g. Toronto'), { target: { value: 'Springfield' } });
    expect(asks()).toBe(true);
});

it("says when the transcript couldn't be loaded", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    getTranscript.mockRejectedValue(new Error('offline'));
    await open();
    expect(showError).toHaveBeenCalledWith(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
});

it('tries again when the page is left after a save failed', async () => {
    const page = await openPage();
    profile.update.mockRejectedValueOnce(new Error('offline'));
    type('Keep it short');
    await leave();
    await act(async () => { page.unmount(); });
    expect(profile.update.mock.calls).toEqual([['Keep it short'], ['Keep it short']]);
});

it('tries again when the save fails just after the page is left', async () => {
    const page = await openPage();
    let fail: (reason: Error) => void = () => {};
    profile.update.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    type('Keep it short');
    await leave();
    await act(async () => { page.unmount(); });
    await act(async () => { fail(new Error('offline')); });
    expect(profile.update.mock.calls).toEqual([['Keep it short'], ['Keep it short']]);
});

it('saves nothing on leaving when nothing was typed', async () => {
    const page = await openPage();
    await act(async () => { page.unmount(); });
    expect(profile.update).not.toHaveBeenCalled();
});
