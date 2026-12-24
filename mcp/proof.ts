/** What a story comes from, and what proves a job's requirements. Both point to real saved things. */
import { z } from 'zod';
import { findCourses } from '../src/services/candidateProfileContext';
import type { CandidateEducationCourse, CourseLink, EntryLink, ExperienceBlock } from '../src/modules/resume/types';

const id = z.string().trim().min(1).max(100);
export const entryLink = z.object({ type: z.literal('entry'), id: id.describe('Resume entry ID') });
export const courseLink = z.object({
    type: z.literal('course'),
    code: id.describe('For example "PLAN 101"'),
    term: id.optional().describe('With the year, for example "Fall 2024". Only needed if the course was taken more than once.'),
});

/** A link as it was passed in: the saved spelling and term are filled in when it is checked. */
type CourseInput = z.infer<typeof courseLink>;

/** The summary isn't an entry. */
export const findEntry = (blocks: ExperienceBlock[], entryId: string): ExperienceBlock | undefined =>
    blocks.find(block => block.id === entryId && block.type !== 'summary');

export const checkCourse = ({ code, term }: CourseInput, courses: CandidateEducationCourse[]): CourseLink => {
    const matches = findCourses(courses, code, term);
    if (!matches[0]) throw new Error(`No course ${code}${term ? ` in ${term}` : ''} on the transcript, or it was withdrawn. Use get_profile to find it. Nothing was saved.`);
    if (!term && matches.length > 1) throw new Error(`${code} was taken more than once. Pass its term: ${matches.map(course => course.term).join(', ')}. Nothing was saved.`);
    return { type: 'course', code: matches[0].code, term: matches[0].term };
};

/** Where a story says it comes from, as it should be saved. */
export const checkOrigin = (link: EntryLink | CourseInput, blocks: ExperienceBlock[], courses: CandidateEducationCourse[]): EntryLink | CourseLink => {
    if (link.type === 'course') return checkCourse(link, courses);
    if (!findEntry(blocks, link.id)) throw new Error(`No resume entry with ID ${link.id}. Use get_profile to find it. Nothing was saved.`);
    return link;
};

export const isOriginMissing = (link: EntryLink | CourseLink, blocks: ExperienceBlock[], courses: CandidateEducationCourse[]): boolean =>
    link.type === 'entry' ? !findEntry(blocks, link.id) : findCourses(courses, link.code, link.term).length === 0;
