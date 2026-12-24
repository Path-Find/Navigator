/** What a resume entry still lacks. Always worked out from the entry, never saved. */
import { text, toTextList } from '../src/services/storage/blockUtils';
import type { ExperienceBlock } from '../src/types';

/** A dash or bullet mark on its own says nothing. */
const hasWords = (value: unknown): boolean => /[\p{L}\p{N}]/u.test(text(value));

/** Empty when nothing is missing. A project often has no organization or dates, and only these three types need bullets. */
export const missingFrom = (block: ExperienceBlock): string[] => {
    if (!['work', 'volunteer', 'project'].includes(block?.type)) return [];
    const isProject = block.type === 'project';
    return [
        hasWords(block.title) ? '' : 'title',
        isProject || hasWords(block.organization) ? '' : 'organization',
        isProject || [block.dateRange, block.start, block.end].some(hasWords) ? '' : 'dates',
        toTextList(block.bullets).some(hasWords) ? '' : 'bullets',
    ].filter(Boolean);
};

/** The entries to finish, hidden ones too, for the interview. Empty when there are none. */
export const formatUnfinished = (blocks: ExperienceBlock[], when: string): string => {
    const unfinished = blocks.map(block => ({ block, missing: missingFrom(block) })).filter(({ block, missing }) => missing.length && text(block.id));
    if (unfinished.length === 0) return '';
    const isAnyHidden = unfinished.some(({ block }) => block.isVisible === false);
    const lines = unfinished.map(({ block, missing }) => {
        const name = [block.title, block.organization].filter(hasWords).join(' at ') || 'no title';
        return `- [${block.id}] ${block.type}: ${name}${hasWords(block.dateRange) ? ` (${block.dateRange})` : ''}. Missing: ${missing.join(', ')}${block.isVisible === false ? '. Hidden' : ''}`;
    });
    return `UNFINISHED RESUME ENTRIES. Ask about these early, ${when}: one short question at a time, such as what they did there. Save what they confirm with save_resume_entries on that ID, passing only what they told you. Never guess duties, numbers or dates.${isAnyHidden ? ' A hidden entry is left out of the resume, scores and letters: it stays hidden when you save, so ask before showing it (isVisible true).' : ''}\n${lines.join('\n')}`;
};
