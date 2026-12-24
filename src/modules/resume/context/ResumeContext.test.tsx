import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../../types';

const storage = vi.hoisted(() => ({ getResumes: vi.fn(), saveResumes: vi.fn(), addResume: vi.fn() }));
vi.mock('../../../services/storageService', () => ({ Storage: storage }));
vi.mock('../../../services/geminiService', () => ({ parseResumeFile: vi.fn() }));
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
const account = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => account }));

import { parseResumeFile } from '../../../services/geminiService';
import { ResumeProvider, useResumeContext } from './ResumeContext';

const profile = (name: string): ResumeProfile => ({ id: 'primary', name, blocks: [] });
const names = (call: number) => storage.saveResumes.mock.calls[call].map(([resume]: ResumeProfile[]) => resume.name);

const open = async () => {
    const { result } = renderHook(() => useResumeContext(), { wrapper: ResumeProvider });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    return result;
};

beforeEach(() => {
    vi.resetAllMocks();
    account.user = { id: 'user-1' };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    storage.getResumes.mockResolvedValue([profile('loaded')]);
});

it('saves one change at a time, comparing each with the one stored before it', async () => {
    const result = await open();
    let finishFirst = () => {};
    storage.saveResumes.mockImplementationOnce(() => new Promise<void>(resolve => { finishFirst = resolve; })).mockResolvedValue(undefined);
    await act(async () => {
        const first = result.current.handleUpdateResume(profile('first'));
        const second = result.current.handleUpdateResume(profile('second'));
        await Promise.resolve();
        expect(storage.saveResumes).toHaveBeenCalledTimes(1);
        finishFirst();
        expect(await Promise.all([first, second])).toEqual([true, true]);
    });
    expect([names(0), names(1)]).toEqual([['first', 'loaded'], ['second', 'first']]);
    expect(result.current.resumes[0].name).toBe('second');
});

it('still counts a change as unsaved after its save fails', async () => {
    const result = await open();
    storage.saveResumes.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    await act(async () => { expect(await result.current.handleUpdateResume(profile('failed'))).toBe(false); });
    await act(async () => { expect(await result.current.handleUpdateResume(profile('retry'))).toBe(true); });
    expect(names(1)).toEqual(['retry', 'loaded']);
});

it('reports whether an import worked, and refuses files the AI service cannot read', async () => {
    const result = await open();
    storage.addResume.mockResolvedValue([profile('imported')]);
    const upload = (type: string) => act(async () => result.current.handleImportResume(new File(['x'], 'cv', { type })));
    expect(await upload('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
    expect(parseResumeFile).not.toHaveBeenCalled();
    expect(await upload('text/plain')).toBe(true);
    expect(result.current.resumes[0].name).toBe('imported');
    vi.mocked(parseResumeFile).mockRejectedValue(new Error('offline'));
    expect(await upload('text/plain')).toBe(false);
});

it('counts resumes as loaded only for the account they came from, and not after a failed read', async () => {
    account.user = null;
    storage.getResumes.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    const seen: [string | undefined, boolean][] = [];
    const { result, rerender } = renderHook(() => {
        const context = useResumeContext();
        seen.push([account.user?.id, context.hasLoaded]);
        return context;
    }, { wrapper: ResumeProvider });
    await waitFor(() => expect(result.current.hasLoaded).toBe(true));

    account.user = { id: 'user-1' };
    rerender();
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
    expect(seen.filter(([id]) => id)).not.toContainEqual(['user-1', true]);

    await act(() => result.current.refreshResumes());
    expect(result.current.hasLoaded).toBe(true);
    expect(result.current.resumes[0].name).toBe('loaded');
});

it('brings back a deleted story when the delete fails, and keeps what was added or changed', async () => {
    const story = (id: string) => ({ id, text: id, tags: [], source: 'general_interview' as const, approvedAt: 1 });
    const signal = (id: string, value: string) => ({ id, key: 'boundary' as const, value, source: 'user_setting' as const, approvedAt: 1 });
    const stored = { signals: [signal('old', 'Before')], stories: [story('a'), story('b')] };
    storage.getResumes.mockResolvedValue([{ ...profile('loaded'), candidateProfile: stored }]);
    storage.saveResumes.mockRejectedValue(new Error('offline'));
    const result = await open();
    const save = (candidateProfile: ResumeProfile['candidateProfile']) => act(async () => {
        await result.current.handleUpdateResume({ ...result.current.resumes[0], candidateProfile });
    });

    await save({ ...stored, stories: [story('b')] });
    expect(result.current.resumes[0].candidateProfile).toEqual(stored);
    // Nothing is waiting to be saved, so leaving the page doesn't ask.
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);

    await save(undefined);
    expect(result.current.resumes[0].candidateProfile).toEqual(stored);

    await save({ signals: [signal('new', 'After')], stories: [story('b'), story('c')] });
    expect(result.current.resumes[0].candidateProfile).toEqual({ signals: [signal('new', 'After')], stories: [story('a'), story('b'), story('c')] });
});
