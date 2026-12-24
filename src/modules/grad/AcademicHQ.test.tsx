import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Transcript } from './types';

const mocks = vi.hoisted(() => ({ parse: vi.fn(), save: vi.fn(), showError: vi.fn(), saved: null as unknown }));
vi.mock('../../services/geminiService', () => ({ parseTranscript: mocks.parse }));
vi.mock('../../services/ai/eduAiService', () => ({ analyzeCurrentProgramRequirements: vi.fn() }));
vi.mock('../../services/storageService', () => ({ Storage: { getTranscript: async () => mocks.saved, saveTranscript: mocks.save } }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock('../../components/common/SharedPageLayout', () => ({ SharedPageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { AcademicHQ } from './AcademicHQ';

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
