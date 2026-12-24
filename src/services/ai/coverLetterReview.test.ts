import { expect, it, vi } from 'vitest';
import { ERROR_MESSAGES } from '../../utils/errorMessages';
import type { ResumeProfile, UserTier } from '../../types';

vi.mock('./aiCore', () => ({ getModel: vi.fn(), callWithRetry: vi.fn(), cleanJsonOutput: (text: string) => text }));
vi.mock('../storage/bucketStorage', () => ({ BucketStorage: { getBucket: async () => null } }));

import { callWithRetry, getModel } from './aiCore';
import { generateCoverLetterWithQuality, generateTailoredSummary } from './jobAiService';

const resume = { id: 'primary', name: 'Primary', blocks: [{ id: 'work-1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: ['Used ArcGIS.'], isVisible: true }] } as ResumeProfile;
const write = (review: unknown, tier: UserTier) => {
    vi.mocked(callWithRetry).mockImplementation(async (fn, context) => {
        vi.mocked(getModel).mockResolvedValue({ generateContent: async () => ({ response: { usageMetadata: {}, text: () => context.event_type === 'critique' ? JSON.stringify(review) : 'Dear team, I plan routes.' } }) });
        return fn({});
    });
    return generateCoverLetterWithQuality('Plan', resume, [], tier);
};

it.each(['plus', 'pro'] as const)('still gives a %s user the letter when its review has no lists', async tier => {
    const result = await write({ decision: 'Weak' }, tier);
    expect(result.text).toContain('I plan routes.');
    expect(result.critique).toMatchObject({ feedback: [], strengths: [], hallucinationAlerts: [] });
});

it('turns a review written as text into a list, so the page can show it', async () => {
    const result = await write({ decision: 'Strong', feedback: 'Name the role', strengths: [null, 'Clear'] }, 'pro');
    expect(result.critique).toEqual({ decision: 'Strong', feedback: ['Name the role'], strengths: ['Clear'], hallucinationAlerts: [] });
});

/** Runs with one reply for each AI call of a kind, in order. The last one repeats, and an error is thrown. */
const run = (replies: { cover_letter: (string | Error)[]; critique: (string | Error)[] }, tier: UserTier, fitScore?: number) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(callWithRetry).mockImplementation(async (fn, context) => {
        const left = replies[context.event_type as keyof typeof replies];
        const reply = left.length > 1 ? left.shift()! : left[0];
        if (reply instanceof Error) throw reply;
        vi.mocked(getModel).mockResolvedValue({ generateContent: async () => ({ response: { usageMetadata: {}, text: () => reply } }) });
        return fn({});
    });
    return generateCoverLetterWithQuality('Plan', resume, [], tier, undefined, undefined, undefined, undefined, undefined, undefined, undefined, fitScore);
};
const WEAK = JSON.stringify({ decision: 'Weak', feedback: ['Name the role'] });

it.each([['plus', undefined], ['pro', undefined], ['pro', 5]] as const)('keeps the letter without a review when the review fails (%s, score %s)', async (tier, score) => {
    for (const failed of ['Sorry, here is my review:', new Error('offline')]) {
        const result = await run({ cover_letter: ['First draft.'], critique: [failed] }, tier, score);
        expect(result.text).toContain('First draft.');
        expect([result.attempts, result.critique, result.decision]).toEqual([1, undefined, undefined]);
    }
});

it("doesn't show an earlier draft's review with a rewritten letter", async () => {
    const result = await run({ cover_letter: ['First draft.', 'Second draft.'], critique: [WEAK, 'not a review'] }, 'pro');
    expect(result.text).toContain('Second draft.');
    expect([result.critique, result.decision]).toEqual([undefined, undefined]);
});

it.each(['plus', 'pro'] as const)('keeps the draft and its review when a rewrite fails (%s)', async tier => {
    const result = await run({ cover_letter: ['First draft.', new Error('offline')], critique: [WEAK] }, tier);
    expect(result.text).toContain('First draft.');
    expect(result).toMatchObject({ attempts: 1, decision: 'Weak', critique: { feedback: ['Name the role'] } });
});

it('still fails when there is no letter at all', async () => {
    await expect(run({ cover_letter: [new Error('offline')], critique: [WEAK] }, 'pro')).rejects.toThrow('offline');
});

const summarize = (reply: string) => {
    vi.mocked(callWithRetry).mockImplementation(async fn => {
        vi.mocked(getModel).mockResolvedValue({ generateContent: async () => ({ response: { usageMetadata: {}, text: () => reply } }) });
        return fn({});
    });
    return generateTailoredSummary('Plan', [resume]);
};

it.each(['{"summary": {"text": "Planner"}}', '{"summary": ["Planner"]}', '{"summary": " "}', '{}', 'null', '"Planner"'])('refuses a tailored summary reply with no text in it: %s', async reply => {
    await expect(summarize(reply)).rejects.toThrow(ERROR_MESSAGES.UNKNOWN_ERROR);
});

it('returns the text of a tailored summary', async () => {
    expect(await summarize('{"summary": "Planner with transit experience."}')).toBe('Planner with transit experience.');
});
