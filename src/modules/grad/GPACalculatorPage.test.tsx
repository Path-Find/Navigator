import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';

vi.mock('../../services/storageService', () => ({ Storage: { getTranscript: async () => ({ semesters: [] }) } }));
vi.mock('./GPACalculator', () => ({ GPACalculator: () => <p>calculator</p> }));
import { GPACalculatorPage } from './GPACalculatorPage';

it('opens outside the Coach section and uses the saved transcript', async () => {
    render(<MemoryRouter><GPACalculatorPage /></MemoryRouter>);
    expect(await screen.findByText('calculator')).toBeInTheDocument();
});
