import React, { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../types';

const storage = vi.hoisted(() => ({ getResumes: vi.fn(), saveResumes: vi.fn(), addResume: vi.fn() }));
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../services/storageService', () => ({ Storage: storage }));
vi.mock('../../services/geminiService', () => ({ parseResumeFile: vi.fn() }));
vi.mock('../../services/eventService', () => ({ EventService: { trackUsage: vi.fn() } }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => toast }));
const account = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string } | null }));
vi.mock('../../contexts/UserContext', () => ({ useUser: () => account }));
// The real editor's state and saving, without its page.
vi.mock('../resume/ResumeEditor', async () => {
    const { useResumeContext } = await import('../resume/context/ResumeContext');
    const { useResumeEditor } = await import('../resume/hooks/useResumeEditor');
    const ResumeEditor = () => {
        const { resumes, handleUpdateResumes } = useResumeContext();
        const { blocks, updateBlock } = useResumeEditor(resumes[0], resumes, handleUpdateResumes);
        return <>
            <output>{blocks.map(b => b.title).join(',')}</output>
            <button onClick={() => updateBlock('a', 'title', 'Edited')}>edit</button>
        </>;
    };
    return { ResumeEditor, ResumeLoading: () => <p>loading</p> };
});

import { ResumeProvider, useResumeContext } from '../resume/context/ResumeContext';
import ResumeModule from './ResumeModule';

const block = (id: string, title: string) => ({ id, type: 'work' as const, title, organization: 'Example Co', dateRange: '2020', bullets: [], isVisible: true });
const resume = (...blocks: ResumeProfile['blocks']): ResumeProfile => ({ id: 'primary', name: 'Primary', blocks });
const titles = (list: ResumeProfile[]) => list[0]?.blocks.map(b => b.title).join(',');

// Another page, such as job scoring, next to a Resume page that can be opened and closed.
const Rest: React.FC = () => {
    const [isOpen, setIsOpen] = useState(false);
    const { resumes } = useResumeContext();
    return <>
        <i data-testid="elsewhere">{titles(resumes)}</i>
        <button onClick={() => setIsOpen(!isOpen)}>toggle</button>
        {isOpen && <ResumeModule />}
    </>;
};
const app = () => <ResumeProvider><Rest /></ResumeProvider>;
const click = (name: string) => act(async () => { screen.getByText(name).click(); });
const editor = () => screen.getByRole('status').textContent;

beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    account.user = { id: 'user-1' };
    storage.getResumes.mockResolvedValue([resume(block('a', 'Planner'))]);
    storage.saveResumes.mockResolvedValue(undefined);
});

it('gives the rest of the app what was edited on the Resume page', async () => {
    await act(async () => { render(app()); });
    await click('toggle');
    await click('edit');
    await click('toggle');
    expect(screen.getByTestId('elsewhere')).toHaveTextContent('Edited');
});

it('shows entries added elsewhere each time the page opens, after any save still running', async () => {
    await act(async () => { render(app()); });
    await click('toggle');
    await click('edit');
    let finishSave = () => {};
    storage.saveResumes.mockReturnValueOnce(new Promise<void>(resolve => { finishSave = resolve; }));
    await click('toggle');
    storage.getResumes.mockResolvedValue([resume(block('a', 'Edited'), block('c', 'Added by Claude'))]);
    await click('toggle');
    expect(screen.getByText('loading')).toBeInTheDocument();
    await act(async () => finishSave());
    expect(editor()).toBe('Edited,Added by Claude');
    // The next save must know about the new entry, or it would look removed here.
    await click('edit');
    await click('toggle');
    const [saved, loaded] = storage.saveResumes.mock.calls.at(-1)!;
    expect([titles(saved), titles(loaded)]).toEqual(['Edited,Added by Claude', 'Edited,Added by Claude']);
});

it('keeps the copy it has, and says so, when reading again fails', async () => {
    await act(async () => { render(app()); });
    storage.getResumes.mockRejectedValue(new Error('offline'));
    await click('toggle');
    expect(editor()).toBe('Planner');
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Failed to load'));
    expect(storage.saveResumes).not.toHaveBeenCalled();
});

it('tries again to save an edit whose save failed, and never drops it', async () => {
    await act(async () => { render(app()); });
    await click('toggle');
    await click('edit');
    storage.saveResumes.mockRejectedValue(new Error('offline'));
    await click('toggle');
    await click('toggle');
    expect(editor()).toBe('Edited');
    await click('toggle');
    storage.saveResumes.mockResolvedValue(undefined);
    storage.saveResumes.mockClear();
    await click('toggle');
    expect(titles(storage.saveResumes.mock.calls[0][0])).toBe('Edited');
});

it('never opens the editor on the blank resume from before signing in', async () => {
    account.user = null;
    storage.getResumes.mockResolvedValue([resume()]);
    const view = render(app());
    await act(async () => {});
    let finishLoad: (resumes: ResumeProfile[]) => void = () => {};
    storage.getResumes.mockReturnValue(new Promise<ResumeProfile[]>(resolve => { finishLoad = resolve; }));
    account.user = { id: 'user-1' };
    view.rerender(app());
    await click('toggle');
    expect(screen.getByText('loading')).toBeInTheDocument();
    await act(async () => finishLoad([resume(block('a', 'Planner'))]));
    expect(editor()).toBe('Planner');
});
