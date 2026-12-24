import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../../types';

// The real storage under the real provider: only the session and the database are stood in for.
const world = vi.hoisted(() => ({
    session: 'user-1' as string | null | 'unreadable',
    user: { id: 'user-1' } as { id: string } | null,
    rows: [] as { profile_id: string; content: unknown }[],
    /** Runs before each database call. */
    onCall: () => {},
}));
vi.mock('../../../lib/auth-client', () => ({
    authClient: {
        getSession: async () => {
            if (world.session === 'unreadable') throw new TypeError('Failed to fetch');
            return { data: { session: world.session ? { user: { id: world.session } } : null }, error: null };
        },
    },
}));
vi.mock('../../../lib/data-client', () => {
    // What the real client answers when it has no token to send.
    const reply = async (answer: () => unknown[] | null) => {
        world.onCall();
        return typeof world.session === 'string' && world.session !== 'unreadable'
            ? { data: answer(), error: null }
            : { data: null, error: { message: 'AuthRequiredError: Authentication required. A valid token is needed to access the resource.' } };
    };
    return {
        dataClient: {
            from: () => ({
                select: () => ({ eq: () => ({ order: () => reply(() => world.rows) }) }),
                upsert: (row: { profile_id: string; content: unknown }) => reply(() => {
                    world.rows = [...world.rows.filter(({ profile_id }) => profile_id !== row.profile_id), { profile_id: row.profile_id, content: row.content }];
                    return null;
                }),
            }),
        },
    };
});
const parseResumeFile = vi.hoisted(() => vi.fn());
vi.mock('../../../services/geminiService', () => ({ parseResumeFile }));
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: world.user }) }));

import { invalidateUserIdCache } from '../../../services/storage/storageCore';
import { ERROR_MESSAGES } from '../../../utils/errorMessages';
import { ResumeProvider, useResumeContext } from './ResumeContext';

const block = (id: string, title: string) => ({ id, type: 'work' as const, title, organization: 'Example Co', dateRange: '2020', bullets: ['Did work'], isVisible: true });
const real: ResumeProfile = {
    id: 'primary', name: 'Real resume', blocks: [block('a', 'Planner'), block('b', 'Analyst')],
    formAnswers: [{ id: 'q1', question: 'Notice period?', answer: 'Two weeks' }],
};
const edited: ResumeProfile = { ...real, blocks: [block('a', 'Senior Planner'), real.blocks[1]] };
const storedProfile = () => world.rows[0]?.content as ResumeProfile;

const open = async () => {
    const view = renderHook(() => useResumeContext(), { wrapper: ResumeProvider });
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    return view.result;
};
type Context = Awaited<ReturnType<typeof open>>;
const save = (context: Context, profile: ResumeProfile) => act(async () => context.current.handleUpdateResume(profile));
const upload = (context: Context) => act(async () => context.current.handleImportResume(new File(['x'], 'cv.txt', { type: 'text/plain' })));
/** The session changes, and the few seconds the last answer is remembered for go by. */
const setSession = (session: typeof world.session) => { world.session = session; invalidateUserIdCache(); };

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    world.user = { id: 'user-1' };
    world.rows = [{ profile_id: 'primary', content: real }];
    world.onCall = () => {};
    setSession('user-1');
    parseResumeFile.mockResolvedValue([block('c', 'Editor')]);
});

it.each([null, 'unreadable'] as const)('says a save failed when the session is %s, keeps the edit, and stores it on a retry', async session => {
    const context = await open();
    setSession(session);
    expect(await save(context, edited)).toBe(false);
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    expect(context.current.resumes[0].blocks[0].title).toBe('Senior Planner');
    expect(storedProfile()).toEqual(real);

    // Straight after signing back in, while the missing ID would still be remembered.
    world.session = 'user-1';
    expect(await save(context, context.current.resumes[0])).toBe(true);
    expect(storedProfile().blocks.map(({ title }) => title)).toEqual(['Senior Planner', 'Analyst']);
});

it('puts a form answer back when it could not be saved', async () => {
    const context = await open();
    setSession(null);
    expect(await save(context, { ...real, formAnswers: [] })).toBe(false);
    expect(context.current.resumes[0].formAnswers).toEqual(real.formAnswers);
});

it.each([1, 2])('explains a session that drops at database call %i of a save', async at => {
    const context = await open();
    let calls = 0;
    world.onCall = () => { calls += 1; if (calls === at) world.session = null; };
    expect(await save(context, edited)).toBe(false);
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    expect(storedProfile()).toEqual(real);
});

it('says an import failed when the session dropped while the file was read, and leaves the resume alone', async () => {
    const context = await open();
    parseResumeFile.mockImplementationOnce(async () => { setSession(null); return [block('c', 'Editor')]; });
    expect(await upload(context)).toBe(false);
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    expect(context.current.resumes).toEqual([real]);

    world.session = 'user-1';
    expect(await upload(context)).toBe(true);
    expect(storedProfile()).toMatchObject({ name: 'Real resume', blocks: [{ title: 'Planner' }, { title: 'Analyst' }, { title: 'Editor' }] });
});

it('never takes a blank profile for a signed-in person\'s resume when the session could not be read', async () => {
    setSession('unreadable');
    const context = await open();
    expect(toast.showError).toHaveBeenCalledOnce();
    expect(context.current.resumes).toEqual([]);

    setSession('user-1');
    expect(await save(context, { id: 'primary', name: 'Primary Experience', blocks: [] })).toBe(false);
    expect(storedProfile()).toEqual(real);
});

it('still gives a signed-out visitor a blank profile without an error', async () => {
    world.user = null;
    setSession(null);
    const context = await open();
    expect(context.current.resumes).toMatchObject([{ id: 'primary', blocks: [] }]);
    expect(toast.showError).not.toHaveBeenCalled();
});

it('saves an edit whose save failed before importing a file', async () => {
    const context = await open();
    setSession(null);
    expect(await save(context, edited)).toBe(false);

    // Still failing: the import stops and the edit stays on screen.
    expect(await upload(context)).toBe(false);
    expect(context.current.resumes[0].blocks[0].title).toBe('Senior Planner');
    expect(storedProfile()).toEqual(real);

    setSession('user-1');
    expect(await upload(context)).toBe(true);
    for (const { blocks } of [storedProfile(), context.current.resumes[0]]) {
        expect(blocks.map(({ title }) => title)).toEqual(['Senior Planner', 'Analyst', 'Editor']);
    }
});

it('keeps both an import and an edit made while it was being stored', async () => {
    const context = await open();
    let editing: Promise<boolean> | undefined;
    world.onCall = () => { editing ??= context.current.handleUpdateResume(edited); };
    expect(await upload(context)).toBe(true);
    await act(async () => { expect(await editing).toBe(true); });
    for (const { blocks } of [storedProfile(), context.current.resumes[0]]) {
        expect(blocks.map(({ title }) => title)).toEqual(['Senior Planner', 'Analyst', 'Editor']);
    }
});
