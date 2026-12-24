import { beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../types';

/** The browser's session, shared by every tab, and what this tab sent. */
const world = vi.hoisted(() => ({ session: 'sam', writes: [] as { user_id: string; content: { name: string } }[] }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getSession: async () => ({ data: { session: { user: { id: world.session } } } }) } }));
vi.mock('../../lib/data-client', () => ({
    dataClient: {
        from: () => {
            const read = { select: () => read, eq: () => read, order: async () => ({ data: [], error: null }) };
            return { ...read, upsert: async (row: typeof world.writes[number]) => { world.writes.push(row); return { error: null }; } };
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
