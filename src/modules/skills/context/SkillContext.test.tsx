import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { CustomSkill } from '../../../types';

const world = vi.hoisted(() => ({ user: null as { id: string } | null }));
const { getSkills, saveSkill } = vi.hoisted(() => ({ getSkills: vi.fn(), saveSkill: vi.fn() }));
vi.mock('../../../services/storageService', () => ({ Storage: { getSkills, saveSkill } }));
vi.mock('../../../services/eventService', () => ({ EventService: { trackUsage: vi.fn() } }));
const toast = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => toast }));
vi.mock('../../../contexts/UserContext', () => ({ useUser: () => ({ user: world.user }) }));

import { ERROR_MESSAGES } from '../../../utils/errorMessages';
import { SkillProvider, useSkillContext } from './SkillContext';

const skill = (name: string): CustomSkill => ({ id: name, name, proficiency: 'expert', user_id: 'user', created_at: '', updated_at: '' });
/** Answers to `getSkills`, given by hand and in any order. */
let answers: ((skills: CustomSkill[]) => void)[] = [];
const answer = (read: number, ...names: string[]) => act(async () => answers[read](names.map(skill)));
const open = () => renderHook(() => useSkillContext(), { wrapper: SkillProvider });
const names = (view: ReturnType<typeof open>) => view.result.current.skills.map(({ name }) => name);

beforeEach(() => {
    vi.clearAllMocks();
    answers = [];
    getSkills.mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
    world.user = null;
});

it('loads the skills once someone signs in', async () => {
    const view = open();
    // Anything read before signing in finds nothing.
    await act(async () => answers.forEach(resolve => resolve([])));
    answers = [];
    world.user = { id: 'sam' };
    view.rerender();
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(view.result.current.isLoading).toBe(true);
    await answer(0, 'SQL');
    expect(names(view)).toEqual(['SQL']);
    expect(view.result.current.isLoading).toBe(false);
});

it('never shows one account the skills of another, even when the first read finishes last', async () => {
    world.user = { id: 'sam' };
    const view = open();
    await answer(0, 'SQL');
    world.user = { id: 'kit' };
    view.rerender();
    expect(names(view)).toEqual([]);
    world.user = { id: 'lee' };
    view.rerender();
    await answer(2, 'Pottery');
    await answer(1, 'Sailing');
    expect(names(view)).toEqual(['Pottery']);
});

it('clears the list when the session ends', async () => {
    world.user = { id: 'sam' };
    const view = open();
    await answer(0, 'SQL');
    world.user = null;
    view.rerender();
    expect(names(view)).toEqual([]);
});

it('keeps a skill added while the list was loading', async () => {
    world.user = { id: 'sam' };
    const view = open();
    act(() => view.result.current.updateSkills(current => [...current, skill('Knitting')]));
    expect(names(view)).toEqual(['Knitting']);
    // Read before Knitting was saved, so the list is read again.
    await answer(0, 'SQL');
    expect(names(view)).toEqual(['Knitting']);
    await answer(1, 'Knitting', 'SQL');
    expect(names(view)).toEqual(['Knitting', 'SQL']);
});

it('says when a verified skill did not reach the account, and does not show it', async () => {
    world.user = { id: 'sam' };
    const view = open();
    await answer(0);
    saveSkill.mockRejectedValue(new Error(ERROR_MESSAGES.SESSION_UNCONFIRMED));
    const saved = await act(async () => view.result.current.handleInterviewComplete('Verified', 'SQL'));
    expect(saved).toBe(false);
    expect(toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    expect(names(view)).toEqual([]);
});

it('is only settled once the list belongs to whoever is signed in, or could not be loaded', async () => {
    const seen: [string | undefined, boolean, string[]][] = [];
    const view = renderHook(() => {
        const context = useSkillContext();
        seen.push([world.user?.id, context.hasSettled, context.skills.map(({ name }) => name)]);
        return context;
    }, { wrapper: SkillProvider });
    // Nobody is signed in, so there is nothing to wait for.
    expect(view.result.current.hasSettled).toBe(true);
    world.user = { id: 'sam' };
    view.rerender();
    expect(view.result.current.hasSettled).toBe(false);
    await answer(0, 'SQL');
    world.user = { id: 'kit' };
    view.rerender();
    await answer(1, 'Pottery');
    expect(view.result.current.hasSettled).toBe(true);
    expect(seen.filter(([user, settled]) => user && settled).every(([user, , names]) => names[0] === (user === 'sam' ? 'SQL' : 'Pottery'))).toBe(true);

    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    getSkills.mockRejectedValueOnce(new Error('offline'));
    world.user = { id: 'lee' };
    view.rerender();
    expect(view.result.current.hasSettled).toBe(false);
    await waitFor(() => expect(view.result.current.hasSettled).toBe(true));
    expect(names(view)).toEqual([]);
});

it("says when the skills couldn't be loaded, instead of only showing none", async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    getSkills.mockRejectedValue(new Error('offline'));
    world.user = { id: 'sam' };
    const view = open();
    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(ERROR_MESSAGES.SKILLS_NOT_LOADED));
    expect(getSkills).toHaveBeenCalledWith(true);
    expect(view.result.current.isLoading).toBe(false);
});
