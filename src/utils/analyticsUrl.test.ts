import { describe, expect, it } from 'vitest';
import { ROUTES } from '../constants';
import { withoutQueryOrHash } from './analyticsUrl';

const site = 'https://example.com';
const sent = (path: string) => withoutQueryOrHash({ type: 'pageview', url: `${site}${path}` })?.url;

describe('withoutQueryOrHash', () => {
    it('drops a reset-password token', () => {
        expect(sent('/reset-password?token=made-up-token')).toBe(`${site}/reset-password`);
    });

    it('drops a fragment, with or without a query', () => {
        expect(sent('/verify-email#code=made-up')).toBe(`${site}/verify-email`);
        expect(sent('/verify-email?a=1#b')).toBe(`${site}/verify-email`);
    });

    it('drops the query of a connection request', () => {
        expect(sent(`${ROUTES.CONNECT}?state=made-up`)).toBe(`${site}${ROUTES.CONNECT}`);
    });

    it('leaves a plain address alone', () => {
        expect(sent('/history')).toBe(`${site}/history`);
    });
});
