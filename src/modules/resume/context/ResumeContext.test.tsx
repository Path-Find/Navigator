import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../../types';

const storage = vi.hoisted(() => ({ getResumes: vi.fn(), saveResumes: vi.fn(), addResume: vi.fn() }));
vi.mock('../../../services/storageService', () => ({ Storage: storage }));
vi.mock('../../../services/geminiService', () => ({ parseResumeFile: vi.fn() }));
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: { id: 'user-1' } }) }));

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
