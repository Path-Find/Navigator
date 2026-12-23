/** A YYYY-MM-DD day in the app's short date style. Read and written as UTC, so no timezone moves it. */
export const formatCalendarDate = (date: string): string =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
