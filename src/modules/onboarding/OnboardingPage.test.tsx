import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const importResume = vi.hoisted(() => vi.fn());
// The same objects on every render, as in the app: new ones would set off its effects again.
const { resumes, searchParams } = vi.hoisted(() => ({ resumes: [], searchParams: new URLSearchParams() }));
vi.mock('react-router', () => ({ useNavigate: () => vi.fn(), useSearchParams: () => [searchParams] }));
vi.mock('../resume/context/ResumeContext', () => ({
    useResumeContext: () => ({ resumes, handleImportResume: importResume, isParsingResume: false }),
}));
vi.mock('./PlansOnboardingStep', () => ({ PlansOnboardingStep: () => null }));
type StepProps = { handleNext: () => void; toggleJourney: (id: string) => void; handleFileUpload: (file: File) => void };
vi.mock('./components/JourneyStep', () => ({ JourneyStep: ({ toggleJourney, handleNext }: StepProps) => <><button onClick={() => toggleJourney('exploring')}>choose</button><button onClick={handleNext}>next</button></> }));
vi.mock('./components/NameStep', () => ({ NameStep: ({ handleNext }: StepProps) => <button onClick={handleNext}>next</button> }));
vi.mock('./components/PrivacyStep', () => ({ PrivacyStep: ({ handleNext }: StepProps) => <button onClick={handleNext}>next</button> }));
vi.mock('./components/ResumeUploadStep', () => ({ ResumeUploadStep: ({ handleFileUpload }: StepProps) => <button onClick={() => handleFileUpload(new File(['x'], 'cv.pdf'))}>upload</button> }));
vi.mock('./components/ProfileProcessingStep', () => ({ ProfileProcessingStep: () => <p>processing</p> }));
vi.mock('./components/FinalLaunchStep', () => ({ FinalLaunchStep: () => <p>ready</p> }));
vi.mock('framer-motion', async original => ({ ...await original<object>(), AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { OnboardingPage } from './OnboardingPage';

const reachUpload = () => {
    render(<OnboardingPage />);
    fireEvent.click(screen.getByText('choose'));
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByText('next'));
};
const upload = (worked: boolean) => {
    importResume.mockResolvedValue(worked);
    return act(async () => { fireEvent.click(screen.getByText('upload')); });
};

beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); return () => { vi.useRealTimers(); }; });

it('returns to the upload step when the resume could not be imported', async () => {
    reachUpload();
    await upload(false);
    expect(screen.getByText('upload')).toBeInTheDocument();
    await upload(true);
    expect(screen.getByText('processing')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2500); });
    expect(screen.getByText('ready')).toBeInTheDocument();
});
