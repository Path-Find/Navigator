import { describe, it, expect, vi } from 'vitest';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

const insert = vi.hoisted(() => vi.fn().mockResolvedValue({ error: null }));
vi.mock('../../lib/data-client', () => ({ dataClient: { from: () => ({ insert }) } }));
vi.mock('../../lib/auth-client', () => ({ authClient: { getSession: async () => ({ data: { session: { user: { id: 'u' } } } }) } }));

import { callWithRetry, cleanJsonOutput } from './aiCore';

const context = { event_type: 'job_extraction', prompt: 'p', model: 'm', job_id: 'job-1' };

describe('callWithRetry', () => {
    it.each([
        ['monthly_interview_limit', ERROR_MESSAGES.MONTHLY_INTERVIEWS_REACHED],
        ['weekly_limit_reached', ERROR_MESSAGES.WEEKLY_QUOTA_EXCEEDED],
        ['free_limit_reached', ERROR_MESSAGES.FREE_LIMIT_REACHED],
        ['email_unverified', ERROR_MESSAGES.AUTH_EMAIL_UNVERIFIED],
    ])('says so at once when the plan limit is reached (%s)', async (reason, shown) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const call = vi.fn().mockRejectedValue(new Error(`Proxy Error: 429 429 - {"error":"Limit reached","reason":"${reason}","used":3}`));
        await expect(callWithRetry(call, context, 3, 1)).rejects.toThrow(shown);
        expect(call).toHaveBeenCalledOnce();
    });

    it('still retries when the AI is busy', async () => {
        const call = vi.fn().mockRejectedValueOnce(new Error('Proxy Error: 429')).mockResolvedValue('ok');
        await expect(callWithRetry(call, context, 3, 1)).resolves.toBe('ok');
    });

    it('logs the job inside metadata, because logs has no job_id column', async () => {
        insert.mockClear();
        await callWithRetry(async () => 'ok', context);
        await vi.waitFor(() => expect(insert).toHaveBeenCalled());
        expect(insert.mock.calls[0][0]).not.toHaveProperty('job_id');
        expect(insert.mock.calls[0][0].metadata).toMatchObject({ job_id: 'job-1' });
    });
});

describe('cleanJsonOutput', () => {
    it('should return valid JSON string as is', () => {
        const input = '{"key": "value"}';
        expect(cleanJsonOutput(input)).toBe(input);
    });

    it('should extract JSON from standard ```json block', () => {
        const input = '```json\n{"key": "value"}\n```';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should extract JSON from generic ``` block', () => {
        const input = '```\n{"key": "value"}\n```';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle whitespace around the block', () => {
        const input = '   ```json\n{"key": "value"}\n```   ';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should extract JSON embedded in other text', () => {
        const input = 'Here is the JSON:\n```json\n{"key": "value"}\n```\nHope this helps!';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle broken markdown (missing end tag)', () => {
        // The regex fallback logic handles this case
        const input = '```json\n{"key": "value"}';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle broken markdown (missing start tag)', () => {
        // The regex fallback logic handles this case
        const input = '{"key": "value"}\n```';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle case-insensitive markdown tags', () => {
        const input = '```JSON\n{"key": "value"}\n```';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle empty content', () => {
        const input = '```json\n```';
        expect(cleanJsonOutput(input)).toBe('');
    });

    it('should handle empty string and whitespace-only strings', () => {
        expect(cleanJsonOutput('')).toBe('');
        expect(cleanJsonOutput('   ')).toBe('');
        expect(cleanJsonOutput('\n\t\r')).toBe('');
    });

    it('should extract the first JSON block when multiple blocks exist', () => {
        const input = 'Here is the first:\n```json\n{"first": 1}\n```\nAnd the second:\n```json\n{"second": 2}\n```';
        expect(cleanJsonOutput(input)).toBe('{"first": 1}');
    });

    it('should return plain text as is if no code blocks are present', () => {
        const input = 'Just some plain text without any code blocks or JSON.';
        expect(cleanJsonOutput(input)).toBe(input);
    });

    it('should handle markdown with trailing text and spaces after closing tag', () => {
        const input = '```json\n{"key": "value"}\n```   \nSome trailing text';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });

    it('should handle malformed json without code blocks but trailing spaces', () => {
        const input = '   {"key": "value"}   ';
        expect(cleanJsonOutput(input)).toBe('{"key": "value"}');
    });
});
