import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const showError = vi.hoisted(() => vi.fn());
const saveSkill = vi.hoisted(() => vi.fn());
vi.mock('react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ showError }) }));
vi.mock('../../../services/storageService', () => ({ Storage: { saveSkill } }));
vi.mock('../hooks/useSkillDiscovery', () => ({ useSkillDiscovery: () => ({ verifiedSkills: [], uniqueDiscovered: ['Data Analysis'] }) }));

import { ResumeDiscoverySidebar } from './ResumeDiscoverySidebar';

it('says so when a discovered keyword cannot be saved as a skill', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    saveSkill.mockRejectedValue(new Error('offline'));
    const onSkillsUpdated = vi.fn();
    render(<ResumeDiscoverySidebar initialResume={{ id: 'p', name: 'P', blocks: [] }} blocks={[]} skills={[]}
        onApplySuggestion={vi.fn()} onDismissSuggestion={vi.fn()} onSkillsUpdated={onSkillsUpdated} />);
    fireEvent.click(screen.getByText('Data Analysis'));
    await waitFor(() => expect(showError).toHaveBeenCalledWith('Failed to add Data Analysis. Please try again.'));
    expect(onSkillsUpdated).not.toHaveBeenCalled();
});
