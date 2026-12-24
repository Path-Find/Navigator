import { getUserFriendlyError } from '../../../utils/errorMessages';
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { ResumeProfile } from '../../../types';
import { Storage } from '../../../services/storageService';
import { parseResumeFile } from '../../../services/geminiService';
import { useToast } from '../../../contexts/ToastContext';
import { useUser } from '../../../contexts/UserContext';

interface ResumeContextType {
    resumes: ResumeProfile[];
    isParsingResume: boolean;
    importError: string | null;
    isLoading: boolean;

    // Actions
    /** Resolves to false when the file could not be imported; the error is already shown. */
    handleImportResume: (file: File) => Promise<boolean>;
    /** Resolves to false when the change could not be saved; the error is already shown. */
    handleUpdateResume: (updatedResume: ResumeProfile) => Promise<boolean>;
    /** Resolves to false when the change could not be saved. */
    handleUpdateResumes: (resumes: ResumeProfile[]) => Promise<boolean>;
    setImportError: (error: string | null) => void;
    clearImportError: () => void;
}

// The formats the AI service can read. Word files are not among them.
const IMPORT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'];

const ResumeContext = createContext<ResumeContextType | undefined>(undefined);

export const useResumeContext = () => {
    const context = useContext(ResumeContext);
    if (!context) {
        throw new Error('useResumeContext must be used within a ResumeProvider');
    }
    return context;
};

export const ResumeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { showError } = useToast();
    const { user } = useUser();
    const [resumes, setResumesState] = useState<ResumeProfile[]>([]);
    // Always the latest list, so back-to-back saves do not undo each other.
    const resumesRef = useRef<ResumeProfile[]>([]);
    // What this tab last loaded or saved, to tell its own changes from ones made elsewhere.
    const syncedRef = useRef<ResumeProfile[]>([]);
    const saveQueueRef = useRef<Promise<void> | null>(null);
    // Saving is only safe once the stored resumes have been read.
    const hasLoadedRef = useRef(false);
    const setResumes = useCallback((next: ResumeProfile[]) => {
        resumesRef.current = next;
        setResumesState(next);
    }, []);
    const [isParsingResume, setIsParsingResume] = useState(false);
    const [importError, setImportError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    // Initial Load
    useEffect(() => {
        let mounted = true;
        setIsLoading(true);
        hasLoadedRef.current = false;
        Storage.getResumes(Boolean(user)).then(loadedResumes => {
            if (mounted) {
                hasLoadedRef.current = true;
                syncedRef.current = loadedResumes;
                setResumes(loadedResumes);
                setIsLoading(false);
            }
        }).catch(err => {
            console.error("Failed to load resumes:", err);
            if (mounted) {
                setIsLoading(false);
                showError("Failed to load resumes. Please refresh.");
            }
        });
        return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id]);

    const handleImportResume = useCallback(async (file: File) => {
        if (!IMPORT_TYPES.includes(file.type)) {
            const message = "That file type can't be read. Please use a PDF, PNG, JPEG or text file.";
            setImportError(message);
            showError(message);
            return false;
        }
        setIsParsingResume(true);
        setImportError(null);
        try {
            // Wrap FileReader in promise — readAsDataURL is called INSIDE the promise
            // so that onload/onerror handlers are guaranteed to be set first
            await new Promise<void>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = async () => {
                    try {
                        const result = reader.result as string;
                        if (!result || !result.includes(',')) {
                            throw new Error('Failed to read file: unexpected format');
                        }
                        const base64 = result.split(',')[1];
                        const blocks = await parseResumeFile(base64, file.type);

                        const newResume: ResumeProfile = {
                            id: crypto.randomUUID(),
                            name: file.name.replace(/\.[^/.]+$/, ""),
                            blocks
                        };

                        const updatedResumes = await Storage.addResume(newResume);
                        hasLoadedRef.current = true;
                        syncedRef.current = updatedResumes;
                        setResumes(updatedResumes);
                        resolve();
                    } catch (err) {
                        reject(err);
                    }
                };
                reader.onerror = () => reject(new Error("Failed to read file"));
                reader.readAsDataURL(file);
            });
            return true;
        } catch (err) {
            console.error("Import Failed:", err);
            const message = getUserFriendlyError(err);
            setImportError(message);
            showError(message);
            return false;
        } finally {
            setIsParsingResume(false);
        }
    }, [setResumes, showError]);

    const handleUpdateResumes = useCallback(async (changed: ResumeProfile[]) => {
        if (!hasLoadedRef.current) {
            showError("Your resume hasn't loaded, so changes can't be saved. Please refresh.");
            return false;
        }
        const withChanges = (list: ResumeProfile[]) => {
            const changedById = new Map(changed.map(resume => [resume.id, resume]));
            const existingIds = new Set(list.map(resume => resume.id));
            return [
                ...list.map(resume => changedById.get(resume.id) ?? resume),
                ...changed.filter(resume => !existingIds.has(resume.id)),
            ];
        };
        setResumes(withChanges(resumesRef.current));
        // One at a time: each save compares against what the one before it stored.
        const store = async () => {
            await Storage.saveResumes(changed, syncedRef.current);
            syncedRef.current = withChanges(syncedRef.current);
        };
        // With nothing waiting it starts right away, so an edit made while leaving the page still saves.
        const save = saveQueueRef.current ? saveQueueRef.current.then(store) : store();
        const settled: Promise<void> = save.catch(() => undefined).then(() => {
            if (saveQueueRef.current === settled) saveQueueRef.current = null;
        });
        saveQueueRef.current = settled;
        try {
            await save;
            return true;
        } catch (err) {
            // Keep the edit on screen so it is not lost. Form answers go back to what is stored:
            // their editor holds its own draft, and a delete must not look done.
            console.error("Failed to save resumes:", err);
            setResumes(resumesRef.current.map(resume => {
                const tried = changed.find(({ id }) => id === resume.id);
                const synced = syncedRef.current.find(({ id }) => id === resume.id);
                const failed = tried && synced && resume.formAnswers === tried.formAnswers && tried.formAnswers !== synced.formAnswers;
                return failed ? { ...resume, formAnswers: synced.formAnswers } : resume;
            }));
            showError(getUserFriendlyError(err));
            return false;
        }
    }, [setResumes, showError]);

    const handleUpdateResume = useCallback(
        (updatedResume: ResumeProfile) => handleUpdateResumes([updatedResume]),
        [handleUpdateResumes]
    );

    const clearImportError = useCallback(() => {
        setImportError(null);
    }, []);

    return (
        <ResumeContext.Provider value={{
            resumes,
            isParsingResume,
            importError,
            isLoading,
            handleImportResume,
            handleUpdateResume,
            handleUpdateResumes,
            setImportError,
            clearImportError
        }}>
            {children}
        </ResumeContext.Provider>
    );
};
