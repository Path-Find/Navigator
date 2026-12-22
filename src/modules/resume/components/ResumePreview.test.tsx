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

it('leaves out hidden entries and puts current, then recent, work first', () => {
    const entry = (id: string, dateRange: string, isVisible = true) =>
        ({ id, type: 'work' as const, title: id, organization: '', dateRange, bullets: [], isVisible });
    render(<ResumePreview currentBlockIds={['Marked']} blocks={[entry('Old', '2015-2018'), entry('Hidden', '2019', false), entry('Recent', '2021-2025'), entry('Marked', '2020'), entry('Newest', 'Sep 2025 – Present')]} />);
    expect(screen.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual(['Newest', 'Marked', 'Recent', 'Old']);
});

it('starts with the name and contact details', () => {
    const blocks = [{ id: '1', type: 'work' as const, title: 'Planner', organization: 'City', dateRange: '2020', isVisible: true, bullets: [] }];
    render(<ResumePreview blocks={blocks} header={{ name: 'Sam Lee', email: 'sam@example.com', phone: '555-0100', website: 'https://example.com/' }} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Sam Lee');
    for (const text of ['sam@example.com', '555-0100', 'example.com']) expect(screen.getByText(text)).toBeInTheDocument();
});
