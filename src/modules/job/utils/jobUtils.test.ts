import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ResumeProfile } from '../../resume/types';
import type { SavedJob } from '../types';
import { buildResumeClipboardText, getDeadlineInfo, getTailoredBlocks } from './jobUtils';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 2, 10, 14)); });
afterEach(() => { vi.useRealTimers(); });

it.each([
    ['2026-03-09', 'Closed'], ['2026-03-10', 'Closes today'], ['2026-03-11', 'Closes in 1d'], ['2026-03-17', 'Closes in 7d'],
])('a %s deadline reads "%s"', (deadline, label) => { expect(getDeadlineInfo(deadline)?.label).toBe(label); });

const block = (id: string, extra = {}) => ({ id, type: 'work', title: id, organization: 'City', dateRange: '2020', bullets: [`did ${id}`], isVisible: true, ...extra });
const resume = {
    name: 'Me',
    blocks: [block('summary', { type: 'summary', bullets: ['Transit planner.'] }), block('shown'), block('hidden', { isVisible: false })],
} as unknown as ResumeProfile;
const copy = (recommendedBlockIds?: string[]) => buildResumeClipboardText({ analysis: { recommendedBlockIds } } as unknown as SavedJob, resume);

it('never copies hidden entries, even recommended ones', () => {
    expect(copy(['shown', 'hidden'])).not.toContain('did hidden');
});

it('copies everything visible when nothing was recommended', () => {
    expect(copy([])).toBe('Me\n\nSummary\nTransit planner.\n\nExperience\nshown | City | 2020\n• did shown\n');
});

it('builds a tailored resume from the chosen entries and their reworded text', () => {
    const job = {
        analysis: { recommendedBlockIds: ['shown', 'hidden'] },
        tailoredSummary: 'Made for this job.',
        tailoredResumes: { shown: ['reworded'] },
    } as unknown as SavedJob;
    const withExtra = { ...resume, blocks: [...resume.blocks, block('not chosen')] } as unknown as ResumeProfile;
    expect(getTailoredBlocks(job, withExtra).map(({ id, bullets }) => [id, bullets])).toEqual([['summary', ['Made for this job.']], ['shown', ['reworded']]]);
    expect(resume.blocks[1].bullets).toEqual(['did shown']);
});

it('keeps the tailored summary when the resume has none', () => {
    const job = { tailoredSummary: 'Made for this job.' } as unknown as SavedJob;
    const noSummary = { ...resume, blocks: [block('shown')] } as unknown as ResumeProfile;
    expect(getTailoredBlocks(job, noSummary).map(({ type, bullets }) => [type, bullets])).toEqual([['summary', ['Made for this job.']], ['work', ['did shown']]]);
});
