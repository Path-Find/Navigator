import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CourseEditModal } from './CourseEditModal';

const onSave = vi.fn();
const open = async (credits: number) => {
    render(
        <CourseEditModal
            isOpen onClose={() => {}} onDelete={() => {}} onSave={onSave} currentSemIndex={0}
            course={{ code: 'GEO 101', title: 'Maps', grade: 'A', credits }} availableSemesters={[{ term: 'Fall', year: 2019 }]}
        />
    );
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    return screen.getByRole<HTMLInputElement>('spinbutton');
};
const savedCredits = () => {
    fireEvent.click(screen.getByText('Save Changes'));
    return onSave.mock.calls[0][0].credits as unknown;
};

beforeEach(() => { onSave.mockClear(); });

it('stays empty when cleared, and takes the new number', async () => {
    const credits = await open(3);
    fireEvent.change(credits, { target: { value: '' } });
    expect(credits.value).toBe('');
    fireEvent.change(credits, { target: { value: '6' } });
    expect(savedCredits()).toBe(6);
});

it('saves a cleared box as no credits', async () => {
    fireEvent.change(await open(3), { target: { value: '' } });
    expect(savedCredits()).toBe(0);
});

it('shows and keeps the credits it was opened with', async () => {
    expect((await open(0)).value).toBe('0');
    expect(savedCredits()).toBe(0);
});
