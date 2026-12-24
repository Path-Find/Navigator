import type { ExperienceBlock } from '../../types';

const BLOCK_TYPES: readonly unknown[] = ['summary', 'work', 'education', 'project', 'skill', 'volunteer', 'other'] satisfies ExperienceBlock['type'][];
export const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
/** The text in a list. Anything that isn't a list has none. */
export const toTextList = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(item => item.trim()) : [];

/**
 * Entries read from storage or an AI reply, with any missing or malformed field made safe to show.
 * A missing ID gets the same one on every read, so saving still recognises the entry.
 */
export const toSafeBlocks = (blocks: unknown): ExperienceBlock[] => !Array.isArray(blocks) ? [] : blocks.flatMap((item: unknown, index) => {
    if (!item || typeof item !== 'object') return [];
    const block = item as Partial<ExperienceBlock>;
    const bullets: unknown = block.bullets;
    return [{
        ...block,
        id: text(block.id) || `entry-${index}`,
        type: BLOCK_TYPES.includes(block.type) ? block.type as ExperienceBlock['type'] : 'other',
        title: text(block.title),
        organization: text(block.organization),
        dateRange: text(block.dateRange),
        bullets: (Array.isArray(bullets) ? bullets : [bullets]).filter((bullet): bullet is string => typeof bullet === 'string'),
        isVisible: block.isVisible !== false,
    }];
});

export const areBlocksEqual = (a: { type: string; title?: string; organization?: string }, b: { type: string; title?: string; organization?: string }) => {
    if (a.type !== b.type) return false;
    const normTitleA = String(a.title || "").toLowerCase().trim();
    const normTitleB = String(b.title || "").toLowerCase().trim();
    const normOrgA = String(a.organization || "").toLowerCase().trim();
    const normOrgB = String(b.organization || "").toLowerCase().trim();

    if (['work', 'education', 'project', 'volunteer'].includes(a.type)) {
        return normTitleA === normTitleB && normOrgA === normOrgB;
    }
    if (a.type === 'skill') return normTitleA === normTitleB;
    if (a.type === 'summary') return true;
    return false;
};
