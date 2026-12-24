import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FormAnswerList } from './FormAnswerList';
import { ResumeProvider } from '../../resume/context/ResumeContext';
import type { ResumeProfile } from '../../../types';

const mocks = vi.hoisted(() => ({ getResumes: vi.fn(), saveResumes: vi.fn(), showSuccess: vi.fn(), showError: vi.fn() }));

vi.mock('../../../services/storageService', () => ({ Storage: { getResumes: mocks.getResumes, saveResumes: mocks.saveResumes } }));
vi.mock('../../../services/geminiService', () => ({ parseResumeFile: vi.fn() }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: { id: 'me' } }) }));
vi.mock('../../../contexts/ToastContext', () => {
    const toast = { showSuccess: mocks.showSuccess, showError: mocks.showError };
    return { useToast: () => toast };
});

const shifts = { id: 'a1', question: 'Can you work weekends?', answer: 'Yes', note: 'Example Town only' };
const notice = { id: 'a2', question: 'What is your notice period?', answer: 'Two weeks' };
const profile = (formAnswers?: (typeof notice)[]): ResumeProfile => ({ id: 'primary', name: 'Primary', blocks: [], formAnswers });

const show = async (formAnswers = [shifts, notice]) => {
    mocks.getResumes.mockResolvedValue([profile(formAnswers)]);
    const view = render(<ResumeProvider><FormAnswerList /></ResumeProvider>);
    await waitFor(() => expect(mocks.getResumes).toHaveBeenCalled());
    await screen.findByText(formAnswers[0].question);
    return view;
};
const button = (name: string) => screen.getByRole('button', { name });
const field = (name: string) => screen.getByRole('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const savedAnswers = () => (mocks.saveResumes.mock.calls.at(-1)?.[0] as ResumeProfile[])[0].formAnswers;

beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveResumes.mockResolvedValue(undefined);
});

describe('FormAnswerList', () => {
    it('shows each question, answer and note', async () => {
        await show();
        const [first, second] = screen.getAllByRole('listitem');
        for (const text of [shifts.question, shifts.answer, shifts.note]) expect(within(first).getByText(text)).toBeInTheDocument();
        expect(within(second).getByText(notice.answer)).toBeInTheDocument();
    });

    it('shows nothing when there are no answers', async () => {
        mocks.getResumes.mockResolvedValue([profile()]);
        const { container } = render(<ResumeProvider><FormAnswerList /></ResumeProvider>);
        await waitFor(() => expect(mocks.getResumes).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
    });

    it('edits all three fields, keeping the ID, and returns focus to the edit button', async () => {
        await show();
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        expect(field('Question')).toHaveFocus();
        expect(field('Question')).toHaveAttribute('maxlength', '500');
        expect(field('Answer')).toHaveAttribute('maxlength', '2000');
        expect(field('Note')).toHaveAttribute('maxlength', '500');
        type('Question', ' Can you work Sundays? ');
        type('Answer', 'No');
        type('Note', '  ');
        fireEvent.click(button('Save'));

        await waitFor(() => expect(button('Edit answer: Can you work Sundays?')).toHaveFocus());
        expect(savedAnswers()).toEqual([{ id: 'a1', question: 'Can you work Sundays?', answer: 'No' }, notice]);
        // What was loaded goes with the save, so changes made elsewhere are kept.
        expect(mocks.saveResumes.mock.calls[0][1]).toEqual([profile([shifts, notice])]);
    });

    it('writes nothing when an edit is cancelled or changes nothing', async () => {
        await show();
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        fireEvent.click(button('Save'));
        await waitFor(() => expect(button(`Edit answer: ${shifts.question}`)).toHaveFocus());
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        type('Answer', 'No');
        fireEvent.keyDown(field('Answer'), { key: 'Escape' });
        expect(screen.getByText('Yes')).toBeInTheDocument();
        expect(mocks.saveResumes).not.toHaveBeenCalled();
    });

    it('requires a question and an answer', async () => {
        await show();
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        for (const name of ['Question', 'Answer']) {
            const before = (field(name) as HTMLTextAreaElement).value;
            type(name, '   ');
            expect(button('Save')).toBeDisabled();
            fireEvent.submit(screen.getByRole('form'));
            type(name, before);
        }
        type('Note', '');
        expect(button('Save')).toBeEnabled();
        expect(mocks.saveResumes).not.toHaveBeenCalled();
    });

    it('deletes an answer and moves focus to the next one', async () => {
        await show();
        fireEvent.click(button(`Remove answer: ${shifts.question}`));
        await waitFor(() => expect(button(`Edit answer: ${notice.question}`)).toHaveFocus());
        expect(screen.queryByText(shifts.question)).not.toBeInTheDocument();
        expect(savedAnswers()).toEqual([notice]);
        expect(mocks.showSuccess).toHaveBeenCalled();
    });

    it('removes the whole section with the last answer', async () => {
        const { container } = await show([shifts]);
        fireEvent.click(button(`Remove answer: ${shifts.question}`));
        await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        expect(savedAnswers()).toEqual([]);
    });

    it('keeps the draft open after a failed save, and does not show it as saved', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mocks.saveResumes.mockRejectedValueOnce(new Error('Failed to fetch'));
        await show();
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        type('Answer', 'Only Saturdays');
        fireEvent.click(button('Save'));

        await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith('Connection issue. Check your internet and try again.'));
        expect(field('Answer')).toHaveValue('Only Saturdays');

        // Trying again sends the edit; cancelling instead would have shown the stored answer.
        fireEvent.click(button('Save'));
        await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
        expect(savedAnswers()?.[0].answer).toBe('Only Saturdays');
        expect(mocks.saveResumes).toHaveBeenCalledTimes(2);
    });

    it('shows the stored answer when a failed edit is cancelled', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mocks.saveResumes.mockRejectedValueOnce(new Error('Failed to fetch'));
        await show();
        fireEvent.click(button(`Edit answer: ${shifts.question}`));
        type('Answer', 'Only Saturdays');
        fireEvent.click(button('Save'));
        await waitFor(() => expect(mocks.showError).toHaveBeenCalled());
        fireEvent.click(button('Cancel'));
        expect(screen.getByText('Yes')).toBeInTheDocument();
        expect(screen.queryByText('Only Saturdays')).not.toBeInTheDocument();
    });

    it('brings an answer back when deleting it fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mocks.saveResumes.mockRejectedValueOnce(new Error('Failed to fetch'));
        await show();
        fireEvent.click(button(`Remove answer: ${shifts.question}`));
        await waitFor(() => expect(button(`Edit answer: ${shifts.question}`)).toHaveFocus());
        expect(mocks.showError).toHaveBeenCalled();
        expect(mocks.showSuccess).not.toHaveBeenCalled();
    });
});
