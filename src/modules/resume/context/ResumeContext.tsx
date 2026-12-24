import { ERROR_MESSAGES, getUserFriendlyError } from '../../../utils/errorMessages';
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { ResumeProfile } from '../../../types';
import { Storage } from '../../../services/storageService';
import { parseResumeFile } from '../../../services/geminiService';
import { useToast } from '../../../contexts/ToastContext';
import { useUser } from '../../../contexts/UserContext';
import { sameValue } from '../../../services/storage/jobMerge';
import { watchEdits } from '../../../services/storage/unsavedEdits';

interface ResumeContextType {
    resumes: ResumeProfile[];
    isParsingResume: boolean;
    importError: string | null;
    isLoading: boolean;
    /** False while loading and after a failed load, when an empty `resumes` doesn't mean there are none. */
    hasLoaded: boolean;

    // Actions
    /** Resolves to false when the file could not be imported; the error is already shown. */
    handleImportResume: (file: File) => Promise<boolean>;
    /** Resolves to false when the change could not be saved; the error is already shown. */
    handleUpdateResume: (updatedResume: ResumeProfile) => Promise<boolean>;
    /** Resolves to false when the change could not be saved. */
    handleUpdateResumes: (resumes: ResumeProfile[]) => Promise<boolean>;
    setImportError: (error: string | null) => void;
    clearImportError: () => void;
    /** Reads the stored resumes again, for changes made outside this tab, such as by Claude. Never rejects. */
    refreshResumes: () => Promise<void>;
}

// The formats the AI service can read. Word files are not among them.
const IMPORT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'];

const withChanges = (list: ResumeProfile[], changed: ResumeProfile[]) => {
    const changedById = new Map(changed.map(resume => [resume.id, resume]));
    const existingIds = new Set(list.map(resume => resume.id));
    return [
        ...list.map(resume => changedById.get(resume.id) ?? resume),
        ...changed.filter(resume => !existingIds.has(resume.id)),
    ];
};

/** Puts back the stored items missing from the list, in their place. Items added or changed since stay as they are. */
const withDeleted = <T extends { id: string; key?: string }>(list: T[] | undefined, stored: T[] | undefined): T[] | undefined => {
    if (!stored?.length) return list;
    // There is one signal and one insight per key, and replacing one gives it a new ID.
    const keyOf = (item: T) => item.key ?? item.id;
    const current = new Map((list ?? []).map(item => [keyOf(item), item]));
    const storedKeys = new Set(stored.map(keyOf));
    return [...stored.map(item => current.get(keyOf(item)) ?? item), ...(list ?? []).filter(item => !storedKeys.has(keyOf(item)))];
};

const withDeletedContext = (context: ResumeProfile['candidateProfile'], stored: ResumeProfile['candidateProfile']): ResumeProfile['candidateProfile'] => stored && {
    ...stored,
    ...context,
    signals: withDeleted(context?.signals, stored.signals) ?? [],
    stories: withDeleted(context?.stories, stored.stories) ?? [],
    insights: withDeleted(context?.insights, stored.insights),
};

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
    /** One at a time: each save compares against what the one before it stored. */
    const enqueue = useCallback((task: () => Promise<void>): Promise<void> => {
        // With nothing waiting it starts right away, so an edit made while leaving the page still saves.
        const run = saveQueueRef.current ? saveQueueRef.current.then(task) : task();
        const settled: Promise<void> = run.catch(() => undefined).then(() => {
            if (saveQueueRef.current === settled) saveQueueRef.current = null;
        });
        saveQueueRef.current = settled;
        return run;
    }, []);
    /** Saves these resumes as they are now, since an import may have changed them while this waited. */
    const store = useCallback(async (ids: string[]) => {
        const latest = resumesRef.current.filter(({ id }) => ids.includes(id));
        await Storage.saveResumes(latest, syncedRef.current);
        syncedRef.current = withChanges(syncedRef.current, latest);
    }, []);
    /** Resumes on screen with changes that are not stored, for example because a save failed. */
    const unsavedIds = useCallback((): string[] => !hasLoadedRef.current ? [] : resumesRef.current
        .filter(resume => !sameValue(resume, syncedRef.current.find(({ id }) => id === resume.id)))
        .map(({ id }) => id), []);
    useEffect(() => watchEdits({
        isUnsaved: () => unsavedIds().length > 0,
        beforeSignOut: {
            what: 'your resume',
            // A save already going may be enough.
            save: () => saveQueueRef.current ?? enqueue(() => store(unsavedIds())).catch(err => { console.error('Failed to save resumes:', err); }),
        },
    }), [enqueue, store, unsavedIds]);
    const [isParsingResume, setIsParsingResume] = useState(false);
    const [importError, setImportError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    // Whose resumes these are: right after signing in, they are still the signed-out ones.
    const accountId = user?.id ?? null;
    const [loadedFor, setLoadedFor] = useState<string | null>();

    // The latest read, so one that finishes late can't replace newer resumes.
    const loadIdRef = useRef(0);
    const initialLoadRef = useRef<Promise<void> | null>(null);
    const adoptStored = useCallback((stored: ResumeProfile[]) => {
        loadIdRef.current += 1;
        hasLoadedRef.current = true;
        syncedRef.current = stored;
        setResumes(stored);
        setLoadedFor(accountId);
        setIsLoading(false);
    }, [accountId, setResumes]);

    // Initial Load
    useEffect(() => {
        const loadId = ++loadIdRef.current;
        setIsLoading(true);
        setLoadedFor(undefined);
        hasLoadedRef.current = false;
        const load: Promise<void> = Storage.getResumes(Boolean(user)).then(stored => {
            if (loadId === loadIdRef.current) adoptStored(stored);
        }).catch(err => {
            console.error("Failed to load resumes:", err);
            if (loadId === loadIdRef.current) {
                setIsLoading(false);
                showError(ERROR_MESSAGES.RESUMES_NOT_LOADED);
            }
        }).finally(() => {
            if (initialLoadRef.current === load) initialLoadRef.current = null;
        });
        initialLoadRef.current = load;
        return () => { loadIdRef.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id]);

    const refreshResumes = useCallback(async () => {
        setImportError(null);
        if (!initialLoadRef.current) {
            await enqueue(async () => {
                // The account changed while this waited, and its own load is running.
                if (initialLoadRef.current) return;
                const unsaved = unsavedIds();
                if (unsaved.length > 0) await store(unsaved);
                const loadId = ++loadIdRef.current;
                const stored = await Storage.getResumes(true);
                // Skipped when the account changed or something was edited meanwhile.
                if (loadId === loadIdRef.current && unsavedIds().length === 0) adoptStored(stored);
            }).catch(err => {
                // What is on screen stays, including any edit that still isn't saved.
                console.error("Failed to refresh resumes:", err);
                showError(unsavedIds().length > 0 ? getUserFriendlyError(err) : ERROR_MESSAGES.RESUMES_NOT_LOADED);
            });
        }
        // Also set when the account changed during the read above.
        await initialLoadRef.current;
    }, [adoptStored, enqueue, showError, store, unsavedIds]);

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

                        await enqueue(async () => {
                            // The import builds on the stored copy, so an edit that isn't there yet goes first.
                            const unsaved = unsavedIds();
                            if (unsaved.length > 0) await store(unsaved);
                            const updatedResumes = await Storage.addResume(newResume);
                            // Something was edited meanwhile: keep it on screen. Its own save keeps
                            // the import, and the refresh after that shows both.
                            if (unsavedIds().length > 0) void refreshResumes();
                            else adoptStored(updatedResumes);
                        });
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
    }, [adoptStored, enqueue, refreshResumes, showError, store, unsavedIds]);

    const handleUpdateResumes = useCallback(async (changed: ResumeProfile[]) => {
        if (!hasLoadedRef.current) {
            showError("Your resume hasn't loaded, so changes can't be saved. Please refresh.");
            return false;
        }
        setResumes(withChanges(resumesRef.current, changed));
        try {
            await enqueue(() => store(changed.map(({ id }) => id)));
            return true;
        } catch (err) {
            // Keep the edit on screen so it is not lost, but a delete must not look done. Form answers
            // go back to what is stored: their editor holds its own draft.
            console.error("Failed to save resumes:", err);
            setResumes(resumesRef.current.map(resume => {
                const tried = changed.find(({ id }) => id === resume.id);
                const synced = syncedRef.current.find(({ id }) => id === resume.id);
                if (!tried || !synced) return resume;
                // Anything edited since has its own save, which sends all of it.
                const answersFailed = resume.formAnswers === tried.formAnswers && tried.formAnswers !== synced.formAnswers;
                const contextFailed = resume.candidateProfile === tried.candidateProfile && tried.candidateProfile !== synced.candidateProfile;
                return {
                    ...resume,
                    ...(answersFailed && { formAnswers: synced.formAnswers }),
                    ...(contextFailed && { candidateProfile: withDeletedContext(resume.candidateProfile, synced.candidateProfile) ?? resume.candidateProfile }),
                };
            }));
            showError(getUserFriendlyError(err));
            return false;
        }
    }, [enqueue, setResumes, showError, store]);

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
            hasLoaded: loadedFor === accountId,
            handleImportResume,
            handleUpdateResume,
            handleUpdateResumes,
            setImportError,
            clearImportError,
            refreshResumes
        }}>
            {children}
        </ResumeContext.Provider>
    );
};
