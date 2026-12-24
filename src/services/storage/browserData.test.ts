import { beforeEach, expect, it, vi } from 'vitest';

const reload = vi.fn();
let data: typeof import('./browserData');
const reopen = async () => { vi.resetModules(); data = await import('./browserData'); };

beforeEach(async () => {
    localStorage.clear();
    reload.mockClear();
    vi.stubGlobal('location', { reload });
    await reopen();
});

it('clears the data on the next visit when the page closed while signing out', () => {
    localStorage.setItem('navigator_jobs_history', 'jobs');
    localStorage.setItem('navigator_theme', 'dark');
    sessionStorage.setItem('pending_user_meta', '{}');
    data.finishSigningOut();
    expect(localStorage.getItem('navigator_jobs_history')).toBe('jobs');
    data.startSigningOut();
    data.finishSigningOut();
    expect(localStorage.getItem('navigator_jobs_history')).toBeNull();
    expect(sessionStorage.getItem('pending_user_meta')).toBeNull();
    expect(localStorage.getItem('navigator_theme')).toBe('dark');
    localStorage.setItem('navigator_jobs_history', 'new jobs');
    data.finishSigningOut();
    expect(localStorage.getItem('navigator_jobs_history')).toBe('new jobs');
});

it("clears one person's data before the next person's is used, even after a visit in between", async () => {
    expect(data.isSomeoneElses('sam')).toBe(false);
    localStorage.setItem('navigator_jobs_history', "Sam's jobs");
    localStorage.setItem('navigator_professional_orgs', "Sam's groups");
    await reopen();
    expect(data.isSomeoneElses('robin')).toBe(true);
    expect(localStorage.getItem('navigator_jobs_history')).toBeNull();
    expect(localStorage.getItem('navigator_professional_orgs')).toBeNull();
    expect(reload).toHaveBeenCalledOnce();
    await reopen();
    data.finishSigningOut();
    expect(data.isSomeoneElses('robin')).toBe(false);
});

it('reloads a tab that still holds the last person, without touching what the new one has stored', () => {
    data.isSomeoneElses('sam');
    localStorage.setItem('jobfit_data_owner', 'robin');
    localStorage.setItem('navigator_jobs_history', "Robin's jobs");
    expect(data.isSomeoneElses('robin')).toBe(true);
    expect(localStorage.getItem('navigator_jobs_history')).toBe("Robin's jobs");
    expect(reload).toHaveBeenCalledOnce();
});

it('keeps data for the same person, and for a first sign-in', () => {
    localStorage.setItem('navigator_jobs_history', 'jobs');
    expect(data.isSomeoneElses('sam')).toBe(false);
    expect(data.isSomeoneElses('sam')).toBe(false);
    expect(localStorage.getItem('navigator_jobs_history')).toBe('jobs');
    expect(reload).not.toHaveBeenCalled();
});
