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
