import { expect, it } from 'vitest';
import { ERROR_MESSAGES, getUserFriendlyError } from './errorMessages';

it.each([
    'We don\'t recognize that program.',
    'Upgrade to add role models.',
    'Role model limit reached (3/3). Remove one or upgrade your plan.',
])('keeps a message written for people: %s', message => {
    expect(getUserFriendlyError(message)).toBe(message);
});

it.each([
    'new row violates row-level security policy for table "jobs"',
    'duplicate key value violates unique constraint "waitlist_email_key"',
    "Could not find the table 'public.transcripts' in the schema cache",
    'JWT expired',
    "Cannot read properties of undefined (reading 'map')",
    'x is not a function',
    'Unexpected token < in JSON at position 0',
    'boom\n    at Object.run (/app/index.js:1:2)',
])('hides a technical message: %s', message => {
    expect(getUserFriendlyError(message)).toBe(ERROR_MESSAGES.UNKNOWN_ERROR);
});

it('explains a timeout and copes with an unusable error', () => {
    expect(getUserFriendlyError('Operation timed out after 10000ms')).toBe(ERROR_MESSAGES.TIMEOUT_ERROR);
    expect(getUserFriendlyError({ code: 'x' })).toBe(ERROR_MESSAGES.UNKNOWN_ERROR);
    expect(getUserFriendlyError(undefined)).toBe(ERROR_MESSAGES.UNKNOWN_ERROR);
});

it.each([
    'Failed to fetch resumes: AuthRequiredError: Authentication required. A valid token is needed to access the resource.',
    'Proxy Error: Authentication required. Please sign in again.',
    ERROR_MESSAGES.SESSION_UNCONFIRMED,
])('asks for a sign-in when there was no session: %s', message => {
    expect(getUserFriendlyError(message)).toBe(ERROR_MESSAGES.SESSION_UNCONFIRMED);
});
