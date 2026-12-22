import { expect, it } from 'vitest';
import { isCurrentEntry, withCurrentEnd } from './currentEntry';

it('treats dates ending in Present as current, marked or not', () => {
    expect(isCurrentEntry({ id: '1', dateRange: 'Jan 2020 - Present' })).toBe(true);
    expect(isCurrentEntry({ id: '1', dateRange: 'Jan 2020 - Mar 2021' }, ['1'])).toBe(true);
    expect(isCurrentEntry({ id: '1', dateRange: 'Jan 2020 - Mar 2021' })).toBe(false);
});

it.each([
    ['2020 - Present', false, '2020'],
    ['Jan 2020 – Mar 2021', true, 'Jan 2020 – Present'],
    ['2018-2020', true, '2018 – Present'],
    ['2020', true, '2020 – Present'],
    ['', true, ''],
])('"%s" with current %s becomes "%s"', (range, current, result) => {
    expect(withCurrentEnd(range, current)).toBe(result);
});
