import type { ExperienceBlock } from '../types';

const ENDS_NOW = /(?:\s*[-–—]\s*|\s+to\s+)(?:present|current)\s*$/i;
const SEPARATOR = /\s*[–—]\s*|\s+-\s+|\s+to\s+|(?<=\d{4})-(?=\d{4})/i;

/** An entry is current when it was marked so, or when its dates already say "Present". */
export const isCurrentEntry = (block: Pick<ExperienceBlock, 'id' | 'dateRange'>, markedIds: string[] = []): boolean =>
    markedIds.includes(block.id) || ENDS_NOW.test(block.dateRange || '');

/** Changes only the end of the range, so the start stays exactly as written. */
export const withCurrentEnd = (dateRange: string, current: boolean): string => {
    if (!current) return dateRange.replace(ENDS_NOW, '');
    const start = dateRange.replace(ENDS_NOW, '').split(SEPARATOR)[0].trim();
    return start ? `${start} – Present` : dateRange;
};
