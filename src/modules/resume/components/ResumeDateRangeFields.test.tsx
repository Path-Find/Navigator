import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ResumeDateRangeFields } from './ResumeDateRangeFields';

it('keeps "Present" on an entry not marked as current', () => {
    const onChange = vi.fn();
    render(<ResumeDateRangeFields value="Jan 2020 - Present" onChange={onChange} hideCurrentToggle isCurrentOverride={false} />);
    expect(screen.getByText('Present')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Start month'), { target: { value: '03' } });
    expect(onChange).toHaveBeenCalledWith('Mar 2020 – Present');
});

const Field = ({ initial = '' }: { initial?: string }) => {
    const [value, setValue] = useState(initial);
    return <><ResumeDateRangeFields value={value} onChange={setValue} /><output>{value}</output></>;
};
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('fills in empty dates in any order', () => {
    render(<Field />);
    pick('End month', '08');
    pick('End year', '2025');
    expect(screen.getByLabelText('End month')).toHaveValue('08');
    pick('Start month', '09');
    expect(screen.getByLabelText('Start month')).toHaveValue('09');
    pick('Start year', '2024');
    expect(screen.getByRole('status')).toHaveTextContent('Sep 2024 – Aug 2025');
});

it('can be marked as current and unmarked', () => {
    render(<Field initial="Sep 2024" />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('status')).toHaveTextContent('Sep 2024 – Present');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('status')).toHaveTextContent(/^Sep 2024$/);
});

it('does not invent a month for a year on its own', () => {
    render(<Field initial="2021-2025" />);
    expect(screen.getByLabelText('Start month')).toHaveValue('');
    pick('End month', '08');
    expect(screen.getByRole('status')).toHaveTextContent('2021 – Aug 2025');
});
