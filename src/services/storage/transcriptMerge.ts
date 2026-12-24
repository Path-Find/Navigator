import { comparable, termKey } from '../../modules/grad/utils/termKey';
import type { Course, Semester, Transcript } from '../../modules/grad/types';
import { newestFirst } from '../../modules/grad/utils/gpaUtils';
import { sameValue } from './jobMerge';

/** A course and the term it is in. Courses have no ID, and two can share a code. */
interface Term { term: string; key: string; semester: Semester }
interface Placed extends Term { course: Course }

/** The stored copy can be damaged: a list can be missing, or have empty entries. */
const items = <T>(list?: T[] | null): T[] => Array.isArray(list) ? list.filter(item => item && typeof item === 'object') : [];

/** Each term with a key of its own, in case a term is listed twice. */
const keyed = (semesters?: Semester[]) => {
    const seen = new Map<string, number>();
    return items(semesters).map(semester => {
        const term = termKey(semester.term, semester.year);
        const count = seen.get(term) ?? 0;
        seen.set(term, count + 1);
        return { semester, term, key: `${term}#${count}` };
    });
};

const place = (transcript: Transcript): Placed[] => keyed(transcript.semesters)
    .flatMap(({ semester, term, key }) => items(semester.courses).map(course => ({ course, term, semester, key })));

const sameTerm = (a: Placed, b: Placed) => a.term === b.term;
const sameCode = (a: Placed, b: Placed) => comparable(a.course.code) === comparable(b.course.code);
const sameTitle = (a: Placed, b: Placed) => comparable(a.course.title) === comparable(b.course.title);
const identical = (a: Placed, b: Placed) => sameValue(a.course, b.course);

/** Closest first: unchanged, then edited in place, then moved to another term. */
const MATCHES: ((a: Placed, b: Placed) => boolean)[] = [
    (a, b) => sameTerm(a, b) && identical(a, b),
    (a, b) => sameTerm(a, b) && sameCode(a, b) && sameTitle(a, b),
    (a, b) => sameTerm(a, b) && sameCode(a, b),
    identical,
    (a, b) => sameCode(a, b) && sameTitle(a, b),
    (a, b) => sameTerm(a, b) && sameTitle(a, b),
    sameCode,
];

/** Which course in `to` each course in `from` became, one to one. */
const pair = (from: Placed[], to: Placed[]): Map<Placed, Placed> => {
    const pairs = new Map<Placed, Placed>();
    const taken = new Set<Placed>();
    for (const matches of MATCHES) {
        for (const item of from) {
            if (pairs.has(item)) continue;
            const found = to.find(other => !taken.has(other) && matches(item, other));
            if (!found) continue;
            pairs.set(item, found);
            taken.add(found);
        }
    }
    return pairs;
};

/** The stored fields, with those that changed between `base` and `next`. */
const mergeFields = <T extends object>(stored: T, base: T, next: T): T => {
    const merged = { ...stored } as Record<string, unknown>;
    const before = base as Record<string, unknown>;
    const after = next as Record<string, unknown>;
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (sameValue(before[field], after[field])) continue;
        if (after[field] === undefined) delete merged[field];
        else merged[field] = after[field];
    }
    return merged as T;
};

const undated = (transcript: Transcript) => ({ ...transcript, dateUploaded: 0 });

/**
 * Puts what changed between `base` and `next` onto `stored`, which may have changed elsewhere
 * since `base`. If both changed the same thing, `next` wins.
 */
export const mergeTranscript = (stored: Transcript, base: Transcript, next: Transcript): Transcript => {
    if (sameValue(undated(stored), undated(base))) return next;

    const before = place(base);
    const after = place(next);
    const current = place(stored);
    const toNext = pair(before, after);
    const toStored = pair(before, current);

    const semesters = keyed(stored.semesters).map(({ semester, term, key }) => ({
        term, key, semester,
        courses: current.filter(item => item.key === key).map(item => ({ from: item as Placed | null, course: item.course })),
    }));
    const added: Placed[] = [];
    let newTerm = false;
    const remove = (item: Placed) => {
        for (const semester of semesters) semester.courses = semester.courses.filter(slot => slot.from !== item);
    };
    const replace = (item: Placed, course: Course) => {
        for (const semester of semesters) {
            semester.courses = semester.courses.map(slot => slot.from === item ? { from: item, course } : slot);
        }
    };
    const insert = ({ term, key, semester }: Term, course?: Course) => {
        let target = semesters.find(item => item.key === key) ?? semesters.find(item => item.term === term);
        if (!target) {
            target = { term, key, semester: { ...semester, courses: [] }, courses: [] };
            semesters.push(target);
            newTerm = true;
        }
        if (course) target.courses.push({ from: null, course });
    };

    for (const was of before) {
        const now = toNext.get(was);
        const there = toStored.get(was);
        if (!now) {
            if (there) remove(there);
        } else if (now.term === was.term && identical(was, now)) {
            continue;
        } else if (!there) {
            added.push(now);
        } else {
            const course = mergeFields(there.course, was.course, now.course);
            if (now.term !== was.term && now.term !== there.term) {
                remove(there);
                insert(now, course);
            } else {
                replace(there, course);
            }
        }
    }

    const kept = new Set(toNext.values());
    added.push(...after.filter(item => !kept.has(item)));
    // Also added elsewhere, or by an earlier try of this save: one course, not two.
    const paired = new Set(toStored.values());
    const outside = current.filter(item => !paired.has(item));
    for (const item of added) {
        const index = outside.findIndex(other => sameTerm(item, other) && sameCode(item, other) && sameTitle(item, other));
        if (index < 0) insert(item, item.course);
        else {
            const [twin] = outside.splice(index, 1);
            replace(twin, { ...twin.course, ...item.course });
        }
    }

    const baseTerms = new Map(keyed(base.semesters).map(item => [item.key, item.semester]));
    const nextTerms = new Map(keyed(next.semesters).map(item => [item.key, item.semester]));
    // Terms added here with nothing in them yet.
    for (const item of keyed(next.semesters)) {
        if (!baseTerms.has(item.key) && !item.semester.courses?.length) insert(item);
    }

    const details = (transcript: Transcript) => ({ ...transcript, semesters: undefined, dateUploaded: undefined });
    const fields = (semester: Semester) => ({ ...semester, courses: undefined });
    const merged = {
        ...mergeFields(details(stored), details(base), details(next)),
        dateUploaded: next.dateUploaded,
        semesters: semesters.flatMap(({ key, semester, courses }) => {
            const was = baseTerms.get(key);
            const now = nextTerms.get(key);
            // A term deleted here stays only if something was added to it elsewhere.
            if (was && !now && courses.length === 0) return [];
            const term = was && now ? mergeFields(fields(semester), fields(was), fields(now)) : fields(semester);
            // Without a list to change, it stays as it is stored.
            const isUntouched = courses.length === 0 && !Array.isArray(semester.courses);
            return [{ ...term, courses: isUntouched ? semester.courses : courses.map(slot => slot.course) } as Semester];
        }),
    };
    // The app expects the newest term first.
    return newTerm ? { ...merged, semesters: newestFirst(merged.semesters) } : merged;
};
