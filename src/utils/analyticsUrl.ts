import type { BeforeSend } from '@vercel/analytics/react';

/** Queries and fragments can hold one-time codes, so Analytics only gets the path. */
export const withoutQueryOrHash: BeforeSend = event => ({ ...event, url: event.url.split(/[?#]/)[0] });
