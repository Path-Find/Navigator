import { useEffect, useMemo, useState } from 'react';
import { applicationFinder, type NotionApplication } from '../../../../api/_lib/notionApplications';
import { loadNotionApplications } from '../../../services/notionApplicationsService';
import type { SavedJob } from '../../../types';

/**
 * The Notion row for each job that has one, looked up at display time. It stays beside the jobs
 * and is never put on them, because whatever is on a job gets saved to the database.
 */
export const useNotionApplications = (userId: string | null, jobs: SavedJob[]) => {
    const [loaded, setLoaded] = useState<{ userId: string; applications: NotionApplication[] } | null>(null);

    useEffect(() => {
        if (!userId) return;
        let mounted = true;
        loadNotionApplications().then(applications => {
            if (mounted) setLoaded({ userId, applications: applications ?? [] });
        });
        return () => { mounted = false; };
    }, [userId]);

    // Another account's rows are never used.
    const current = loaded && loaded.userId === userId ? loaded.applications : null;

    const notionApplications = useMemo(() => {
        const find = applicationFinder(current ?? []);
        return new Map(jobs.flatMap(job => {
            const application = find(job.url);
            return application ? [[job.id, application] as const] : [];
        }));
    }, [current, jobs]);

    return { notionApplications, notionSettled: !userId || current !== null };
};
