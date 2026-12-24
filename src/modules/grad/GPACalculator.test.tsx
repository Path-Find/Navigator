import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { Transcript } from './types';
import { GPACalculator } from './GPACalculator';

const show = (...courses: [grade: string, credits: number][]) => render(<GPACalculator transcript={{
    semesters: [{ term: 'Fall', year: 2019, courses: courses.map(([grade, credits], i) => ({ code: `GEO 10${i}`, title: 'Maps', grade, credits })) }],
} as Transcript} />);
const gpa = () => screen.getByText('cGPA').nextElementSibling?.textContent;

it('leaves a course worth 0 credits out of the GPA', () => {
    show(['A', 3], ['F', 0], ['F', 0]);
    expect(gpa()).toBe('3.90');
    expect(screen.getByText('3 Credits')).toBeInTheDocument();
    expect(screen.getByText('Last 60 Credits')).toBeInTheDocument();
});

it('counts courses equally when the transcript lists no credits at all', () => {
    show(['A', 0], ['B', 0]);
    expect(gpa()).toBe('3.45');
});
