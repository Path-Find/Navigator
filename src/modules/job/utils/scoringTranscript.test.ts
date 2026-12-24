import { afterEach, expect, it, vi } from 'vitest';

const getTranscript = vi.hoisted(() => vi.fn());
vi.mock('../../../services/storageService', () => ({ Storage: { getTranscript } }));
import { loadTranscriptForScoring } from './scoringTranscript';

afterEach(() => { vi.useRealTimers(); });

it.each([
    ['fails', () => Promise.reject(new Error('offline'))],
    ['never answers', () => new Promise(() => {})],
])('gives up without blocking when the load %s', async (_name, load) => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    getTranscript.mockImplementation(load);
    const result = loadTranscriptForScoring();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toBeNull();
});

it("waits long enough for this browser's copy when the account never answers", async () => {
    vi.useFakeTimers();
    getTranscript.mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ semesters: [] }), 10_001); }));
    const result = loadTranscriptForScoring();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await result).toEqual({ semesters: [] });
});
