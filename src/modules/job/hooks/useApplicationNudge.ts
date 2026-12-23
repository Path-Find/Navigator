import { useState, useEffect, useCallback } from 'react';
import type { SavedJob } from '../../../types';
import { TIME_PERIODS } from '../../../constants';

const STORAGE_KEY = 'navigator:nudge-dismissed-ids';

const getDismissedIds = (): Set<string> => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
        return new Set();
    }
};

const saveDismissedId = (id: string): void => {
    try {
        const ids = getDismissedIds();
        ids.add(id);
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
    } catch {
        // ignore storage errors
    }
};

export const useApplicationNudge = (
    jobs: SavedJob[],
    isLoading: boolean,
    /** Jobs tracked in Notion, by job ID. */
    notionApplications?: ReadonlyMap<string, unknown>
): { nudgeJob: SavedJob | null; dismissNudge: () => void } => {
    const [nudgeJob, setNudgeJob] = useState<SavedJob | null>(null);

    useEffect(() => {
        if (isLoading || jobs.length === 0) return;

        const dismissedIds = getDismissedIds();
        const now = Date.now();
        const staleJob = jobs.find(j =>
            j.status === 'applied' &&
            // The reminder's buttons set a status, and for these it is set in Notion.
            !notionApplications?.has(j.id) &&
            (now - j.dateAdded) > TIME_PERIODS.APPLIED_NUDGE_THRESHOLD_MS &&
            !dismissedIds.has(j.id)
        );

        const currentNudge = staleJob ?? null;
        queueMicrotask(() => {
            setNudgeJob(prev => prev?.id === currentNudge?.id ? prev : currentNudge);
        });
    }, [jobs, isLoading, notionApplications]);

    const dismissNudge = useCallback(() => {
        if (nudgeJob) saveDismissedId(nudgeJob.id);
        setNudgeJob(null);
    }, [nudgeJob]);

    return { nudgeJob, dismissNudge };
};
