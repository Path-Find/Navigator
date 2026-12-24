import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResumeProfile, SavedJob, Transcript } from '../../types';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

/** The browser's session, shared by every tab, and what this tab sent. */
const world = vi.hoisted(() => ({ session: 'sam', writes: [] as Record<string, unknown>[] }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getSession: async () => ({ data: { session: { user: { id: world.session } } } }) } }));
vi.mock('../../lib/data-client', () => ({
    dataClient: {
        from: () => {
            const none = async () => ({ data: null, error: null });
            const read = { select: () => read, eq: () => read, limit: () => read, maybeSingle: none, order: () => Object.assign(Promise.resolve({ data: [], error: null }), read) };
            const write = async (row: typeof world.writes[number]) => { world.writes.push(row); return { error: null }; };
            return { ...read, upsert: write, insert: write };
        },
    },
}));

const reload = vi.fn();
let ResumeStorage: typeof import('./resumeStorage').ResumeStorage;
beforeEach(async () => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.stubGlobal('location', { reload });
    reload.mockClear();
    world.session = 'sam';
    world.writes = [];
    vi.resetModules();
    ({ ResumeStorage } = await import('./resumeStorage'));
});

it.each([['at once', 0], ['later', 6_000]])("never saves one account's resume into another that signed in from a different tab (%s)", async (_when, wait) => {
    const [resume] = await ResumeStorage.getResumes(true);
    // The other tab signed in as Robin and holds Robin's data now.
    world.session = 'robin';
    localStorage.setItem('jobfit_data_owner', 'robin');
    await vi.advanceTimersByTimeAsync(wait);
    const edited: ResumeProfile = { ...resume, name: "Sam's resume" };
    await ResumeStorage.saveResumes([edited], [resume]).catch(() => undefined);
    expect(world.writes.filter(row => row.user_id !== 'sam')).toEqual([]);

    // Once this tab looks at the session again, it starts over as Robin instead of saving.
    await vi.advanceTimersByTimeAsync(6_000);
    world.writes = [];
    await expect(ResumeStorage.saveResumes([edited], [resume])).rejects.toThrow();
    expect(world.writes).toEqual([]);
    expect(reload).toHaveBeenCalled();
});

describe.each([['at once', 0], ['later', 6_000]])('work that finishes after someone else signed in from a different tab (%s)', (_when, wait) => {
    const openTab = async () => {
        vi.resetModules();
        return { ...await import('./transcriptStorage'), ...await import('./jobStorage') };
    };
    const job = { id: 'j', company: 'Example Works', position: 'Planner', description: '', dateAdded: 1, resumeId: 'primary' } as SavedJob;
    const transcript: Transcript = { id: 't', university: "Sam's University", semesters: [], dateUploaded: 1 };

    it.each([
        ['transcript', (tab: Awaited<ReturnType<typeof openTab>>) => tab.TranscriptStorage.saveTranscript(transcript)],
        ['job', (tab: Awaited<ReturnType<typeof openTab>>) => tab.JobStorage.addJob(job)],
    ])("never puts one account's %s into the other", async (_what, save) => {
        const sams = await openTab();
        await sams.TranscriptStorage.getTranscript();
        world.session = 'robin';
        // Robin's tab clears Sam's data and reloads.
        await (await openTab()).JobStorage.getJobs();
        const robins = await openTab();
        await robins.JobStorage.getJobs();
        expect(reload).toHaveBeenCalledOnce();

        await vi.advanceTimersByTimeAsync(wait);
        const outcome = await save(sams).catch((error: Error) => error.message);
        const reloads = reload.mock.calls.length;
        await vi.advanceTimersByTimeAsync(6_000);

        const next = await openTab();
        expect(await next.JobStorage.getJobs()).toEqual([]);
        expect(await next.TranscriptStorage.getTranscript()).toBeNull();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(world.writes.filter(row => row.user_id !== 'sam')).toEqual([]);
        // Sam's tab says so and starts over as Robin.
        expect(outcome).toBe(ERROR_MESSAGES.SESSION_UNCONFIRMED);
        expect(reloads).toBe(2);
    });
});
