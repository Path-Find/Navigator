import { ERROR_MESSAGES, getUserFriendlyError } from '../../../utils/errorMessages';
import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useLocalStorage } from '../../../hooks/useLocalStorage';
import { Storage } from '../../../services/storageService';
import { getCourseCompletionStatus, type Transcript, type Course, type AdmissionEligibility } from '../types';
import { analyzeCurrentProgramRequirements } from '../../../services/ai/eduAiService';
import { parseTranscript } from '../../../services/geminiService';
import { useToast } from '../../../contexts/ToastContext';

export const useAcademicLogic = () => {
    const [transcript, setTranscriptState] = useState<Transcript | null>(null);
    const [targetCredits, setTargetCredits] = useLocalStorage<number>('NAVIGATOR_TARGET_CREDITS', 0);

    const [tempTranscript, setTempTranscript] = useState<Transcript | null>(null);
    const [showVerification, setShowVerification] = useState(false);
    const [editingCourse, setEditingCourseState] = useState<{
        semIndex: number;
        courseIndex: number;
        course: Course
    } | null>(null);
    const [programRequirements, setProgramRequirements] = useLocalStorage<AdmissionEligibility | null>('NAVIGATOR_PROGRAM_REQUIREMENTS', null);
    const [isAnalyzingRequirements, setIsAnalyzingRequirements] = useState(false);

    const [isParsing, setIsParsing] = useState(false);
    const [parseError, setParseError] = useState<string | null>(null);
    const { showError } = useToast();

    // The latest transcript, so quick edits build on each other before the screen redraws.
    const latest = useRef<Transcript | null>(null);
    const unfinished = useRef(0);
    const stored = useRef<Transcript | null>(null);
    const editing = useRef(false);
    const loadFailed = useRef(false);
    const lastUpload = useRef(0);
    const reviewing = useRef(false);
    useEffect(() => { reviewing.current = showVerification; }, [showVerification]);

    const show = useCallback((next: Transcript | null) => {
        const previous = latest.current;
        latest.current = next;
        setTranscriptState(next);
        // Requirements belong to one program, so a different one starts over.
        if (next?.program !== previous?.program || next?.university !== previous?.university) {
            setProgramRequirements(null);
        }
    }, [setProgramRequirements]);

    // The saved copy can hold changes made elsewhere. It waits while a save is still going, and while
    // a course is open, because the open course is found by its position.
    const showStored = useCallback(() => {
        if (unfinished.current > 0 || editing.current || !stored.current) return;
        const next = stored.current;
        stored.current = null;
        show(next);
    }, [show]);

    const setEditingCourse = useCallback((course: Parameters<typeof setEditingCourseState>[0]) => {
        editing.current = course !== null;
        setEditingCourseState(course);
        showStored();
    }, [showStored]);

    // Initial load from Storage (Local + Cloud Sync)
    useEffect(() => {
        Storage.getTranscript(true)
            // An upload made while this was loading is the newer one.
            .then(loaded => { if (!latest.current) { latest.current = loaded; setTranscriptState(loaded); } })
            .catch(err => {
                console.error('Failed to load transcript:', err);
                loadFailed.current = true;
                showError(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
            });
    }, [showError]);

    const setTranscript = useCallback(async (newTranscript: Transcript | null, { replace = false } = {}) => {
        const previous = latest.current;
        stored.current = null;
        show(newTranscript);
        if (!newTranscript) return;
        unfinished.current += 1;
        try {
            stored.current = await Storage.saveTranscript(newTranscript, replace ? undefined : previous ?? undefined);
        } catch (err) {
            console.error('Failed to sync transcript:', err);
        } finally {
            unfinished.current -= 1;
            showStored();
        }
    }, [show, showStored]);


    const handleFileUpload = useCallback(async (files: File[]) => {
        if (files.length === 0) return;
        const file = files[0];

        const fail = (message: string) => {
            setParseError(message);
            // Only the first upload has a place on the page for it, and an open review covers that.
            if (latest.current || reviewing.current) showError(message);
        };

        if (!file.type.includes('pdf')) {
            fail('Please upload a PDF transcript.');
            return;
        }

        // An upload replaces the saved transcript, and there may be one that isn't on screen.
        if (loadFailed.current) {
            showError(ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED);
            return;
        }

        // Files can finish out of order. Only the last one counts.
        const upload = ++lastUpload.current;
        const isLast = () => upload === lastUpload.current;
        setIsParsing(true);
        setParseError(null);

        try {
            await new Promise<void>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = async () => {
                    const base64 = (reader.result as string).split(',')[1];
                    try {
                        const parsed = await parseTranscript(base64, file.type);
                        if (isLast()) {
                            setTempTranscript(parsed);
                            setShowVerification(true);
                        }
                        resolve();
                    } catch (err: unknown) {
                        reject(err);
                    }
                };
                reader.onerror = () => reject(new Error('Failed to read file'));
                reader.readAsDataURL(file);
            });
        } catch (e: unknown) {
            if (isLast()) fail(getUserFriendlyError(e));
        } finally {
            if (isLast()) setIsParsing(false);
        }
    }, [setTempTranscript, setShowVerification, showError]);

    const toTitleCase = (str: string) => {
        if (!str) return str;
        // If it's all caps and more than one word, title case it
        if (str === str.toUpperCase() && str.length > 3) {
            return str.toLowerCase().split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
        }
        return str;
    };

    const handleVerificationSave = useCallback((verified: Transcript) => {
        if (!verified.semesters || verified.semesters.length === 0) {
            showError(ERROR_MESSAGES.TRANSCRIPT_EMPTY);
            return;
        }

        // Formatter to clean up screaming caps and validate data
        const cleaned: Transcript = {
            ...verified,
            studentName: toTitleCase(verified.studentName || ''),
            university: toTitleCase(verified.university || ''),
            program: toTitleCase(verified.program || ''),
            semesters: verified.semesters.map(sem => ({
                ...sem,
                courses: sem.courses
                    .filter(course => course.title && course.title.trim().length > 0)
                    .map(course => ({
                        ...course,
                        title: toTitleCase(course.title),
                        credits: Number(course.credits) || 0
                    }))
            })).filter(sem => sem.courses.length > 0)
        };

        if (cleaned.semesters.length === 0) {
            showError('No valid courses found. Please ensure your transcript data is correct.');
            return;
        }

        // An open course is found by its position in the old transcript.
        setEditingCourse(null);
        setTranscript(cleaned, { replace: true });

        setTempTranscript(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [setEditingCourse, setTranscript]);

    const handleCourseUpdate = useCallback((updated: Course, targetSemIndex?: number) => {
        const transcript = latest.current;
        if (!transcript || !editingCourse) return;

        const { semIndex: sourceSemIndex, courseIndex } = editingCourse;
        const targetIndex = targetSemIndex !== undefined ? targetSemIndex : sourceSemIndex;

        const newSemesters = [...transcript.semesters];

        if (sourceSemIndex === targetIndex) {
            // Simple update within the same semester
            const newCourses = [...newSemesters[sourceSemIndex].courses];
            newCourses[courseIndex] = updated;
            newSemesters[sourceSemIndex] = { ...newSemesters[sourceSemIndex], courses: newCourses };
        } else {
            // Move between semesters
            // 1. Remove from source
            const sourceCourses = [...newSemesters[sourceSemIndex].courses];
            sourceCourses.splice(courseIndex, 1);
            newSemesters[sourceSemIndex] = { ...newSemesters[sourceSemIndex], courses: sourceCourses };

            // 2. Add to target
            const targetCourses = [...newSemesters[targetIndex].courses];
            targetCourses.push(updated); // Add to end of target semester
            newSemesters[targetIndex] = { ...newSemesters[targetIndex], courses: targetCourses };
        }

        setTranscript({ ...transcript, semesters: newSemesters });
        setEditingCourse(null);
    }, [editingCourse, setEditingCourse, setTranscript]);

    const handleCourseDelete = useCallback(() => {
        const transcript = latest.current;
        if (!transcript || !editingCourse) return;

        const newSemesters = transcript.semesters.map((sem, idx) => {
            if (idx !== editingCourse.semIndex) return sem;
            const newCourses = [...sem.courses];
            newCourses.splice(editingCourse.courseIndex, 1);
            return { ...sem, courses: newCourses };
        });

        setTranscript({ ...transcript, semesters: newSemesters });
        setEditingCourse(null);
    }, [editingCourse, setEditingCourse, setTranscript]);

    const fetchRequirements = useCallback(async () => {
        if (!transcript || !transcript.program || !transcript.university) return;

        setIsAnalyzingRequirements(true);
        try {
            const result = await analyzeCurrentProgramRequirements(
                transcript,
                transcript.program,
                transcript.university
            );
            setProgramRequirements(result);
            if (result.targetCredits) {
                setTargetCredits(result.targetCredits);
            }
        } catch (err: unknown) {
            showError(getUserFriendlyError(err));
        } finally {
            setIsAnalyzingRequirements(false);
        }
    }, [transcript, setProgramRequirements, setTargetCredits, showError]);

    const addSemester = useCallback(() => {
        const transcript = latest.current;
        if (!transcript) return;
        const newSemesters = [...transcript.semesters];

        // Predict next term
        let newTerm = 'Next Term';
        let newYear = new Date().getFullYear();

        if (newSemesters.length > 0) {
            const last = newSemesters[0]; // Assuming reverse chronological order (newest first)
            newYear = last.year;
            if (last.term.toLowerCase().includes('fall') || last.term.toLowerCase().includes('fw')) {
                newTerm = 'Winter';
                newYear++;
            } else if (last.term.toLowerCase().includes('winter')) {
                newTerm = 'Summer';
            } else {
                newTerm = 'Fall';
            }
        }

        newSemesters.unshift({
            term: newTerm,
            year: newYear,
            courses: []
        });

        setTranscript({ ...transcript, semesters: newSemesters });
    }, [setTranscript]);

    const deleteSemester = useCallback((semIndex: number) => {
        const transcript = latest.current;
        if (!transcript) return;
        if (!confirm('Are you sure you want to delete this semester and all its courses?')) return;

        const newSemesters = [...transcript.semesters];
        newSemesters.splice(semIndex, 1);
        setTranscript({ ...transcript, semesters: newSemesters });
    }, [setTranscript]);

    const addCourse = useCallback((semIndex: number) => {
        const transcript = latest.current;
        if (!transcript) return;

        const newCourse: Course = {
            code: 'NEW 100',
            title: 'New Course',
            grade: '', // Empty grade = Planned
            credits: 3.0 // Default credits (usually 3.0 or 0.5 depending on system, user can edit)
        };
        const newSemesters = transcript.semesters.map((sem, i) => i === semIndex ? { ...sem, courses: [...sem.courses, newCourse] } : sem);

        setTranscript({ ...transcript, semesters: newSemesters });
    }, [setTranscript]);

    const totalCredits = useMemo(() => transcript
        ? transcript.semesters.reduce((acc, s) => acc + s.courses.reduce((cAcc, c) => {
            // Only count credits earned: not planned, withdrawn or failed courses
            return getCourseCompletionStatus(c) === 'completed' && !/^(e|f|fail)$|progress/i.test(c.grade.trim()) ? cAcc + (c.credits || 0) : cAcc;
        }, 0), 0)
        : 0, [transcript]);

    const calculatedGpa = useMemo(() => {
        if (!transcript) return '0.00';

        // 4.0 Scale Mapping
        const gradeMap: Record<string, number> = {
            'A+': 4.0, 'A': 4.0, 'A-': 3.7,
            'B+': 3.3, 'B': 3.0, 'B-': 2.7,
            'C+': 2.3, 'C': 2.0, 'C-': 1.7,
            'D+': 1.3, 'D': 1.0, 'D-': 0.7,
            'E': 0, 'F': 0
        };

        let totalPoints = 0;
        let totalUnits = 0;

        transcript.semesters.forEach(sem => {
            sem.courses.forEach(course => {
                const gradeKey = course.grade?.trim().toUpperCase();
                if (!gradeKey) return;

                let points = gradeMap[gradeKey];

                // Numeric fallback
                if (points === undefined && !isNaN(parseFloat(gradeKey))) {
                    const num = parseFloat(gradeKey);
                    if (num >= 90) points = 4.0;
                    else if (num >= 85) points = 3.9;
                    else if (num >= 80) points = 3.7;
                    else if (num >= 77) points = 3.3;
                    else if (num >= 73) points = 3.0;
                    else if (num >= 70) points = 2.7;
                    else if (num >= 67) points = 2.3;
                    else if (num >= 63) points = 2.0;
                    else if (num >= 60) points = 1.7;
                    else if (num >= 50) points = 1.0;
                    else points = 0;
                }

                if (points !== undefined) {
                    const credits = course.credits || 0;
                    totalPoints += points * credits;
                    totalUnits += credits;
                }
            });
        });

        return totalUnits > 0 ? (totalPoints / totalUnits).toFixed(2) : '0.00';
    }, [transcript]);

    const progressPercentage = useMemo(() => targetCredits > 0 ? Math.min((totalCredits / targetCredits) * 100, 100) : 0, [totalCredits, targetCredits]);

    return {
        transcript,
        setTranscript,
        targetCredits,
        setTargetCredits,
        tempTranscript,
        showVerification,
        setShowVerification,
        editingCourse,
        setEditingCourse,
        handleFileUpload,
        isParsing,
        parseError,
        handleVerificationSave,
        handleCourseUpdate,
        handleCourseDelete,
        totalCredits,
        progressPercentage,
        calculatedGpa,
        addSemester,
        deleteSemester,
        addCourse,
        programRequirements,
        isAnalyzingRequirements,

        fetchRequirements
    };
};
