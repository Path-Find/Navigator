import { expect, it, vi } from 'vitest';
import type { ResumeProfile, UserTier } from '../../types';

vi.mock('./aiCore', () => ({ getModel: vi.fn(), callWithRetry: vi.fn(), cleanJsonOutput: (text: string) => text }));
vi.mock('../storage/bucketStorage', () => ({ BucketStorage: { getBucket: async () => null } }));

import { callWithRetry, getModel } from './aiCore';
import { generateCoverLetterWithQuality } from './jobAiService';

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
