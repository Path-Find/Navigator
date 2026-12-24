import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Transcript } from '../../types';
import { CourseVerificationModal } from './CourseVerificationModal';

const onSave = vi.fn();
const open = () => {
    render(<CourseVerificationModal isOpen onClose={() => {}} onSave={onSave} transcript={{
        semesters: [{ term: 'Fall', year: 2019, courses: [
            { code: 'GEO 101', title: 'Maps', grade: 'A', credits: 3 },
            { code: 'GEO 102', title: 'Places', grade: 'B', credits: 6 },
        ] }],
    } as Transcript} />);
    return screen.getAllByRole<HTMLInputElement>('spinbutton');
};
const type = (box: HTMLInputElement, value: string) => fireEvent.change(box, { target: { value } });
const savedCredits = () => {
    fireEvent.click(screen.getByText('Save'));
    return (onSave.mock.calls[0][0] as Transcript).semesters[0].courses.map(course => course.credits);
};

beforeEach(() => { onSave.mockClear(); });

it('stays empty when cleared, and takes the new number', () => {
    const [first] = open();
    type(first, '');
    expect(first.value).toBe('');
    type(first, '1.5');
    expect(savedCredits()).toEqual([1.5, 6]);
});

it('saves a cleared box as no credits', () => {
    type(open()[0], '');
    expect(savedCredits()).toEqual([0, 6]);
});

it('keeps each course its own credits when one is removed after typing', () => {
    const [first] = open();
    type(first, '');
    fireEvent.blur(first);
    fireEvent.click(screen.getAllByLabelText('Remove course')[0]);
    expect(screen.getByRole<HTMLInputElement>('spinbutton').value).toBe('6');
    expect(savedCredits()).toEqual([6]);
});
