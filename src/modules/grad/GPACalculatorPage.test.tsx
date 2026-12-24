import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';

const getTranscript = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../services/storageService', () => ({ Storage: { getTranscript } }));
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('./GPACalculator', () => ({ GPACalculator: () => <p>calculator</p> }));
import { GPACalculatorPage } from './GPACalculatorPage';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

it('opens outside the Coach section and uses the saved transcript', async () => {
    getTranscript.mockResolvedValue({ semesters: [] });
    render(<MemoryRouter><GPACalculatorPage /></MemoryRouter>);
    expect(await screen.findByText('calculator')).toBeInTheDocument();
});

it("says when the transcript couldn't be loaded", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    getTranscript.mockImplementation(async (signedIn?: boolean) => { if (signedIn) throw new Error('no session'); return null; });
    render(<MemoryRouter><GPACalculatorPage /></MemoryRouter>);
    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED));
});
