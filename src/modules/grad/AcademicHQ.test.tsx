import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from './types';

const mocks = vi.hoisted(() => ({ parse: vi.fn(), save: vi.fn(), showError: vi.fn(), saved: null as unknown }));
vi.mock('../../services/geminiService', () => ({ parseTranscript: mocks.parse }));
vi.mock('../../services/ai/eduAiService', () => ({ analyzeCurrentProgramRequirements: vi.fn() }));
vi.mock('../../services/storageService', () => ({ Storage: { getTranscript: async () => mocks.saved, saveTranscript: mocks.save } }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock('../../components/common/SharedPageLayout', () => ({ SharedPageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { AcademicHQ } from './AcademicHQ';
import { ProgramExplorerPage } from './ProgramExplorerPage';

const transcript = (title: string) => ({
    university: 'Example University', program: 'Geography',
    semesters: [{ term: 'Fall', year: 2019, courses: [{ code: 'GEO 101', title, grade: 'A', credits: 3 }] }],
}) as Transcript;
const drop = async (type = 'application/pdf') => {
    const event = new Event('drop', { cancelable: true });
    Object.assign(event, { dataTransfer: { types: ['Files'], files: [new File(['x'], 'transcript', { type })] } });
    await act(async () => { window.dispatchEvent(event); });
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.saved = transcript('Saved course');
    mocks.save.mockImplementation(async (saved: Transcript) => saved);
});

it('opens the review for a transcript dropped over a saved one, and replaces it only on Save', async () => {
    render(<AcademicHQ />);
    await screen.findByText('Saved course');
    mocks.parse.mockResolvedValueOnce(transcript('First file')).mockResolvedValueOnce(transcript('Second file'));

    await drop();
    await screen.findByDisplayValue('First file');
    fireEvent.click(screen.getByText('Cancel'));
    expect(mocks.save).not.toHaveBeenCalled();

    await drop();
    await screen.findByDisplayValue('Second file');
    await act(async () => { fireEvent.click(screen.getByText('Save')); });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(screen.queryByText('Please confirm accuracy.')).not.toBeInTheDocument();
    expect(screen.getByText('Second file')).toBeInTheDocument();
});

it('says so when a transcript dropped over a saved one cannot be read', async () => {
    render(<AcademicHQ />);
    await screen.findByText('Saved course');
    mocks.parse.mockRejectedValueOnce(new Error('No semesters'));
    await drop();
    await waitFor(() => expect(mocks.showError).toHaveBeenCalledOnce());

    await drop('image/png');
    expect(mocks.showError).toHaveBeenLastCalledWith('Please upload a PDF transcript.');
});

/** Replies that arrive when told to, oldest upload first. */
const slowReplies = () => {
    const waiting: { resolve: (reply: Transcript) => void; reject: (error: Error) => void }[] = [];
    mocks.parse.mockImplementation(() => new Promise<Transcript>((resolve, reject) => { waiting.push({ resolve, reject }); }));
    const nth = async (index: number) => { await waitFor(() => expect(waiting.length).toBeGreaterThan(index)); return waiting[index]; };
    return {
        reply: async (index: number, title: string) => { const { resolve } = await nth(index); await act(async () => { resolve(transcript(title)); }); },
        fail: async (index: number) => { const { reject } = await nth(index); await act(async () => { reject(new Error('No semesters')); }); },
    };
};

describe.each([
    ['Transcript', () => <AcademicHQ />],
    ['Programs', () => <MemoryRouter><ProgramExplorerPage /></MemoryRouter>],
])('a first transcript on the %s page', (_name, page) => {
    it('shows and saves the second file after the first is cancelled', async () => {
        mocks.saved = null;
        const { container } = render(page());
        mocks.parse.mockResolvedValueOnce(transcript('First file')).mockResolvedValueOnce(transcript('Second file'));
        const pick = () => act(async () => {
            fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 't.pdf', { type: 'application/pdf' })] } });
        });
        await pick();
        await screen.findByDisplayValue('First file');
        fireEvent.click(screen.getByText('Cancel'));
        await pick();
        await screen.findByDisplayValue('Second file');
        expect(screen.queryByDisplayValue('First file')).not.toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByText('Save')); });
        expect(mocks.save.mock.calls[0][0].semesters[0].courses[0].title).toBe('Second file');
    });
});

it.each([['a first upload', null], ['a saved transcript', transcript('Saved course')]])('shows the new file when it is dropped over an open review, with %s', async (_name, saved) => {
    mocks.saved = saved;
    render(<AcademicHQ />);
    if (saved) await screen.findByText('Saved course');
    mocks.parse.mockResolvedValueOnce(transcript('First file')).mockResolvedValueOnce(transcript('Second file'));
    await drop();
    fireEvent.change(await screen.findByDisplayValue('First file'), { target: { value: 'Edited' } });
    await drop();
    await screen.findByDisplayValue('Second file');
    expect(screen.queryByDisplayValue('Edited')).not.toBeInTheDocument();
});

it('keeps the last file dropped when an earlier one is read more slowly', async () => {
    mocks.saved = null;
    render(<AcademicHQ />);
    const { reply } = slowReplies();
    await drop();
    await drop();
    await reply(1, 'Second file');
    fireEvent.change(await screen.findByDisplayValue('Second file'), { target: { value: 'Edited' } });
    await reply(0, 'First file');
    expect(screen.getByDisplayValue('Edited')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('First file')).not.toBeInTheDocument();
});

it('says nothing about an earlier file that fails after a later one was read', async () => {
    render(<AcademicHQ />);
    await screen.findByText('Saved course');
    const { reply, fail } = slowReplies();
    await drop();
    await drop();
    await reply(1, 'Second file');
    await fail(0);
    expect(mocks.showError).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Second file')).toBeInTheDocument();
});

it('says so when a file dropped over the first open review cannot be read', async () => {
    mocks.saved = null;
    render(<AcademicHQ />);
    mocks.parse.mockResolvedValueOnce(transcript('First file')).mockRejectedValueOnce(new Error('No semesters'));
    await drop();
    await screen.findByDisplayValue('First file');
    await drop();
    await waitFor(() => expect(mocks.showError).toHaveBeenCalledOnce());
});
