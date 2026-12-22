import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Transcript } from '../../../types';
import { CourseRegistry } from './CourseRegistry';

const course = (code: string) => ({ code, title: `Course ${code}`, grade: 'B', credits: 3 });
const transcript = {
    semesters: [
        { term: 'Fall', year: 2024, courses: [course('AAA1')] },
        { term: 'Winter', year: 2023, courses: [course('BBB1'), course('CCC1')] },
    ],
} as Transcript;

it('edits and deletes the right course while searching', () => {
    const setEditingCourse = vi.fn(), deleteSemester = vi.fn(), addCourse = vi.fn();
    render(<CourseRegistry {...{ transcript, setEditingCourse, deleteSemester, addCourse }} addSemester={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(/search courses/i), { target: { value: 'ccc1' } });

    fireEvent.click(screen.getByText('Course CCC1'));
    expect(setEditingCourse).toHaveBeenCalledWith(expect.objectContaining({ semIndex: 1, courseIndex: 1 }));
    fireEvent.click(screen.getByLabelText('Delete semester'));
    expect(deleteSemester).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByText('Add'));
    expect(addCourse).toHaveBeenCalledWith(1);
});
