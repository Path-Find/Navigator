import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { useAcademicLogic } from './useAcademicLogic';
import type { Transcript } from '../types';
import { Storage } from '../../../services/storageService';
import { ERROR_MESSAGES } from '../../../utils/errorMessages';

const toast = vi.hoisted(() => ({ showError: vi.fn(), showSuccess: vi.fn(), showInfo: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
const parseTranscript = vi.hoisted(() => vi.fn());
vi.mock('../../../services/geminiService', () => ({ parseTranscript }));

const mockStorage: Record<string, any> = {
    'NAVIGATOR_TARGET_CREDITS': 20.0
};

vi.mock('../../../hooks/useLocalStorage', () => ({
    useLocalStorage: vi.fn((key: string, initialValue: any) => {
        if (!(key in mockStorage)) {
            mockStorage[key] = initialValue;
        }

        // Wrap with useState so state updates trigger re-renders in the hook
        const [state, setState] = useState(mockStorage[key]);

        const setValue = (newValue: any) => {
            mockStorage[key] = newValue;
            setState(newValue);
        };

        return [state, setValue];
    })
}));

// Mock transcript data
const mockTranscript: Transcript = {
    id: 'test-transcript-id',
    university: 'Test University',
    program: 'Computer Science',
    studentName: 'John Doe',
    cgpa: 3.8,
    dateUploaded: Date.now(),
    semesters: [
        {
            term: 'Fall',
            year: 2023,
            courses: [
                { code: 'CS101', title: 'Intro to CS', grade: 'A', credits: 0.5 },
                { code: 'MATH101', title: 'Calculus I', grade: 'B+', credits: 0.5 }
            ]
        }
    ]
};

describe('useAcademicLogic', () => {
    beforeEach(() => {
        // Reset the mock storage explicitly before every test
        for (const key in mockStorage) {
            delete mockStorage[key];
        }
        mockStorage['NAVIGATOR_TARGET_CREDITS'] = 20.0;
        // A real load waits for the session, so it can fail during a later test and add to its error count.
        vi.spyOn(Storage, 'getTranscript').mockReturnValue(new Promise(() => {}));
    });

    it('initializes with default values', () => {
        const { result } = renderHook(() => useAcademicLogic());
        expect(result.current.transcript).toBeNull();
        expect(result.current.targetCredits).toBe(20.0);
        expect(result.current.totalCredits).toBe(0);
        expect(result.current.progressPercentage).toBe(0);
    });



    it('handles verification save', () => {
        const { result } = renderHook(() => useAcademicLogic());

        act(() => {
            result.current.handleVerificationSave(mockTranscript);
        });

        expect(result.current.transcript).toEqual(mockTranscript);
        expect(result.current.tempTranscript).toBeNull();
    });

    it('calculates total credits accurately', () => {
        const { result } = renderHook(() => useAcademicLogic());

        act(() => {
            result.current.handleVerificationSave(mockTranscript);
        });

        // 0.5 + 0.5 = 1.0
        expect(result.current.totalCredits).toBe(1.0);
        // (1.0 / 20.0) * 100 = 5%
        expect(result.current.progressPercentage).toBe(5);
    });

    it('updates total credits when targetCredits changes', () => {
        const { result } = renderHook(() => useAcademicLogic());

        act(() => {
            result.current.handleVerificationSave(mockTranscript);
            result.current.setTargetCredits(10.0);
        });

        // (1.0 / 10.0) * 100 = 10%
        expect(result.current.progressPercentage).toBe(10);
    });

    it('handles course deletion and updates stats', async () => {
        const { result } = renderHook(() => useAcademicLogic());
        const localTranscript = JSON.parse(JSON.stringify(mockTranscript));

        act(() => {
            result.current.handleVerificationSave(localTranscript);
        });

        expect(result.current.totalCredits).toBe(1.0);

        act(() => {
            result.current.setEditingCourse({
                semIndex: 0,
                courseIndex: 0,
                course: result.current.transcript!.semesters[0].courses[0]
            });
        });

        act(() => {
            result.current.handleCourseDelete();
        });

        await waitFor(() => {
            expect(result.current.transcript?.semesters[0].courses.length).toBe(1);
            expect(result.current.totalCredits).toBe(0.5);
            expect(result.current.progressPercentage).toBe(2.5);
        });
    });

    it('keeps saved program requirements until the program changes', () => {
        mockStorage['NAVIGATOR_PROGRAM_REQUIREMENTS'] = { probability: 'High' };
        const { result } = renderHook(() => useAcademicLogic());
        expect(result.current.programRequirements).toEqual({ probability: 'High' });
        act(() => { result.current.handleVerificationSave(JSON.parse(JSON.stringify(mockTranscript))); });
        expect(result.current.programRequirements).toBeNull();
    });

    const twoCourses = (): Transcript => JSON.parse(JSON.stringify(mockTranscript));
    const codes = (transcript: Transcript | null) => transcript?.semesters[0].courses.map(course => course.code);
    /** A save that finishes when told to, with what the database ended up with. */
    const slowSave = () => {
        const waiting: ((saved: Transcript) => void)[] = [];
        const save = vi.spyOn(Storage, 'saveTranscript').mockImplementation(() => new Promise<Transcript>(done => { waiting.push(done); }));
        // Oldest save first.
        return { save, finish: (saved: Transcript) => act(async () => waiting.shift()!(saved)) };
    };
    const withOutsideCourse = (): Transcript => {
        const saved = twoCourses();
        saved.semesters[0].courses.unshift({ code: 'PLAN300', title: 'Added elsewhere', grade: '', credits: 0.5 });
        return saved;
    };

    it('builds quick edits on each other, then shows what was stored', async () => {
        vi.spyOn(Storage, 'getTranscript').mockResolvedValue(twoCourses());
        const { result } = renderHook(() => useAcademicLogic());
        await waitFor(() => expect(result.current.transcript).not.toBeNull());
        const { save, finish } = slowSave();

        act(() => {
            result.current.addCourse(0);
            result.current.addCourse(0);
        });

        expect(codes(result.current.transcript)).toEqual(['CS101', 'MATH101', 'NEW 100', 'NEW 100']);
        // Each save is told what it changed from.
        expect(save.mock.calls[1][1]).toBe(save.mock.calls[0][0]);
        const storedCopy = withOutsideCourse();
        storedCopy.semesters[0].courses.push(...save.mock.calls[1][0]!.semesters[0].courses.slice(2));
        await finish(withOutsideCourse());
        // The second save is still going, so the first result isn't shown.
        expect(codes(result.current.transcript)).toEqual(['CS101', 'MATH101', 'NEW 100', 'NEW 100']);
        await finish(storedCopy);
        expect(codes(result.current.transcript)).toEqual(['PLAN300', 'CS101', 'MATH101', 'NEW 100', 'NEW 100']);
        vi.restoreAllMocks();
    });

    it('keeps the open course in place until it is closed, when a save brings in changes', async () => {
        vi.spyOn(Storage, 'getTranscript').mockResolvedValue(twoCourses());
        const { result } = renderHook(() => useAcademicLogic());
        await waitFor(() => expect(result.current.transcript).not.toBeNull());
        const { finish } = slowSave();

        act(() => { result.current.addCourse(0); });
        act(() => { result.current.setEditingCourse({ semIndex: 0, courseIndex: 1, course: twoCourses().semesters[0].courses[1] }); });
        await finish(withOutsideCourse());
        expect(codes(result.current.transcript)).toEqual(['CS101', 'MATH101', 'NEW 100']);
        act(() => { result.current.setEditingCourse(null); });
        expect(codes(result.current.transcript)).toEqual(['PLAN300', 'CS101', 'MATH101']);
        vi.restoreAllMocks();
    });

    it('saves an uploaded transcript as a replacement', () => {
        const save = vi.spyOn(Storage, 'saveTranscript').mockResolvedValue(twoCourses());
        const { result } = renderHook(() => useAcademicLogic());
        act(() => { result.current.handleVerificationSave(twoCourses()); });
        expect(save.mock.calls[0][1]).toBeUndefined();
        vi.restoreAllMocks();
    });
});

it("says when the transcript couldn't be loaded, and doesn't let an upload replace it unseen", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.spyOn(Storage, 'getTranscript').mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useAcademicLogic());
    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED));
    await act(() => result.current.handleFileUpload([new File(['x'], 'transcript.pdf', { type: 'application/pdf' })]));
    expect(parseTranscript).not.toHaveBeenCalled();
    expect(toast.showError).toHaveBeenCalledTimes(2);
});
