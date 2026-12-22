import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ResumePreview } from './ResumePreview';

it.each([
    ['Led 12 staff members on sci-fi draft reports in Microsoft Office', 'Led 12 staff members on sci-fi draft reports in Microsoft Office'],
    ['Improved fi eld f i nance and the ti metable', 'Improved field finance and the timetable'],
])('shows "%s" as "%s"', (bullet, shown) => {
    render(<ResumePreview blocks={[{ id: '1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2020', isVisible: true, bullets: [bullet] }]} />);
    expect(screen.getByText(shown)).toBeInTheDocument();
});
