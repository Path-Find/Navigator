/** Ignores case, spacing and punctuation. */
export const comparable = (value: unknown): string => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Matches "Fall", "fall term" and "Fall 2024" for the same year. */
export const termKey = (term: unknown, year: unknown): string => {
    const name = comparable(String(term ?? '').replace(/\d{4}|\b(term|semester|session)\b/gi, '')).replace('autumn', 'fall');
    return `${name === 'fw' ? 'fallwinter' : name} ${Number(year)}`;
};
