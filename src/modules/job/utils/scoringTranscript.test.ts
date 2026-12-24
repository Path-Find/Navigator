import { afterEach, expect, it, vi } from 'vitest';

const getTranscript = vi.hoisted(() => vi.fn());
vi.mock('../../../services/storageService', () => ({ Storage: { getTranscript } }));
import { loadTranscriptForScoring } from './scoringTranscript';

afterEach(() => { vi.useRealTimers(); });

it.each([
    ['fails', () => Promise.reject(new Error('offline'))],
    ['never answers', () => new Promise(() => {})],
])('does not score as if there were no courses when the load %s', async (_name, load) => {
    vi.useFakeTimers();
    getTranscript.mockImplementation(load);
    const result = expect(loadTranscriptForScoring()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
});

it("waits long enough for this browser's copy when the account never answers", async () => {
    vi.useFakeTimers();
    getTranscript.mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ semesters: [] }), 10_001); }));
    const result = loadTranscriptForScoring();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await result).toEqual({ semesters: [] });
});
