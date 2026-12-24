import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResumeProfile } from './types';

const storage = vi.hoisted(() => ({ getResumes: vi.fn(), saveResumes: vi.fn(), addResume: vi.fn() }));
const showError = vi.hoisted(() => vi.fn());
vi.mock('../../services/storageService', () => ({ Storage: storage }));
vi.mock('../../services/geminiService', () => ({ parseResumeFile: vi.fn() }));
vi.mock('../../services/eventService', () => ({ EventService: { trackUsage: vi.fn() } }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError, showSuccess: vi.fn() }) }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => ({ user: { id: 'user-1' } }) }));

import { ResumeProvider, useResumeContext } from './context/ResumeContext';
import { useResumeEditor } from './hooks/useResumeEditor';
import { saveEdits } from '../../services/storage/unsavedEdits';

const block = (id: string, title: string) => ({ id, type: 'work' as const, title, organization: 'City', dateRange: '2024', bullets: ['Did work'], isVisible: true });
const primary: ResumeProfile = { id: 'primary', name: 'Primary', blocks: [block('a', 'Planner')] };
const second: ResumeProfile = { id: 'second', name: 'Second', blocks: [block('b', 'Analyst')] };

// Lets a test make rendering the entries fail.
const onRenderEntries = vi.fn();

// Wired the same way ResumeEditor wires them, without its page layout.
const Editor: React.FC = () => {
    const { resumes, handleUpdateResumes } = useResumeContext();
    const initial = resumes[0] ?? { id: 'primary', name: 'Primary Experience', blocks: [] };
    const { blocks, updateBlock, removeBlock } = useResumeEditor(initial, resumes, handleUpdateResumes);
    if (blocks.length > 0) onRenderEntries();
    return <>
        <output>{blocks.map(b => b.title).join(',')}</output>
        <i data-testid="all">{resumes.map(r => r.id).join(',')}</i>
        <button onClick={() => updateBlock('a', 'title', 'Senior Planner')}>edit</button>
        <button onClick={() => removeBlock('a')}>delete</button>
    </>;
};
class Boundary extends React.Component<{ children: React.ReactNode }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? <p>failed</p> : this.props.children; }
}
const open = () => render(<ResumeProvider><Boundary><Editor /></Boundary></ResumeProvider>, { onRecoverableError: () => undefined });
/** Whether the browser would ask before leaving the page. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('resume autosave', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); onRenderEntries.mockReset(); storage.saveResumes.mockResolvedValue(undefined); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it('does not save a blank resume while the real one is still loading', async () => {
        storage.getResumes.mockReturnValue(new Promise(resolve => setTimeout(() => resolve([primary]), 3000)));
        open();
        await wait(2000);
        expect(storage.saveResumes).not.toHaveBeenCalled();
        await wait(3000);
        expect(screen.getByRole('status')).toHaveTextContent('Planner');
        expect(storage.saveResumes).not.toHaveBeenCalled();
    });

    it('does not save anything after the resume failed to load', async () => {
        storage.getResumes.mockRejectedValue(new Error('offline'));
        open();
        await wait(3000);
        expect(showError).toHaveBeenCalledWith(expect.stringContaining('Failed to load'));
        expect(storage.saveResumes).not.toHaveBeenCalled();
    });

    it('saves an edit once, without dropping the other resumes', async () => {
        storage.getResumes.mockResolvedValue([primary, second]);
        open();
        await wait(0);
        act(() => screen.getByText('edit').click());
        await wait(3000);
        expect(storage.saveResumes).toHaveBeenCalledOnce();
        expect(storage.saveResumes.mock.calls[0][0][0].blocks[0].title).toBe('Senior Planner');
        expect(screen.getByTestId('all')).toHaveTextContent('primary,second');
    });

    it('tries again when a save failed', async () => {
        storage.getResumes.mockResolvedValue([primary]);
        storage.saveResumes.mockRejectedValueOnce(new Error('offline'));
        const { unmount } = open();
        await wait(0);
        act(() => screen.getByText('edit').click());
        await wait(1000);
        expect(showError).toHaveBeenCalledOnce();
        unmount();
        expect(storage.saveResumes).toHaveBeenCalledTimes(2);
        expect(storage.saveResumes.mock.calls[1][0][0].blocks[0].title).toBe('Senior Planner');
    });

    it('saves an edit made just before leaving the page', async () => {
        storage.getResumes.mockResolvedValue([primary]);
        const { unmount } = open();
        await wait(0);
        act(() => screen.getByText('edit').click());
        await wait(100);
        unmount();
        expect(storage.saveResumes).toHaveBeenCalledOnce();
    });

    it('asks before leaving the page only until the edit is saved', async () => {
        storage.getResumes.mockResolvedValue([primary]);
        open();
        await wait(0);
        expect(asks()).toBe(false);
        let finish = () => {};
        storage.saveResumes.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        act(() => screen.getByText('edit').click());
        expect(asks()).toBe(true);
        await wait(1000);
        expect(asks()).toBe(true);
        act(() => screen.getByText('delete').click());
        await wait(1000);
        expect(asks()).toBe(true);
        await act(async () => { finish(); });
        expect(asks()).toBe(false);
    });

    it('is saved before signing out, whether just typed, being saved or failed before', async () => {
        storage.getResumes.mockResolvedValue([primary]);
        open();
        await wait(0);
        expect(await saveEdits()).toBeUndefined();
        expect(storage.saveResumes).not.toHaveBeenCalled();

        storage.saveResumes.mockRejectedValue(new Error('offline'));
        act(() => screen.getByText('edit').click());
        await act(async () => { expect(await saveEdits()).toBe('your resume'); });
        expect(screen.getByRole('status')).toHaveTextContent('Senior Planner');

        let finish = () => {};
        storage.saveResumes.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
        let left: string | undefined = 'still waiting';
        await act(async () => { void saveEdits().then(result => { left = result; }); });
        expect(left).toBe('still waiting');
        await act(async () => { finish(); });
        expect(left).toBeUndefined();
        expect(storage.saveResumes.mock.lastCall?.[0][0].blocks[0].title).toBe('Senior Planner');
    });

    it.each(['once', 'every time'])('never saves because rendering the loaded resume failed %s', async times => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        storage.getResumes.mockResolvedValue([primary]);
        const fail = () => { throw new Error('render failed'); };
        if (times === 'once') onRenderEntries.mockImplementationOnce(fail);
        else onRenderEntries.mockImplementation(fail);
        const { unmount } = open();
        await wait(3000);
        if (times === 'once') expect(screen.getByRole('status')).toHaveTextContent('Planner');
        else expect(screen.getByText('failed')).toBeInTheDocument();
        unmount();
        expect(storage.saveResumes).not.toHaveBeenCalled();
    });

    it('saves when the last entry is deleted on purpose', async () => {
        storage.getResumes.mockResolvedValue([primary]);
        open();
        await wait(0);
        act(() => screen.getByText('delete').click());
        await wait(1000);
        expect(storage.saveResumes).toHaveBeenCalledOnce();
        expect(storage.saveResumes.mock.calls[0][0][0].blocks).toEqual([]);
    });
});
