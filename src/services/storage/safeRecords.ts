import type { CandidateProfileContext, CoverLetterCritique, DistilledJob, JobAnalysis, ResumeProfile, SavedJob, Transcript } from '../../types';
import { text, toTextList } from './blockUtils';

/**
 * Copies of stored records and AI replies that are safe to show when a field is missing or
 * malformed. Only for what leaves storage: saves are merged onto the record as it is stored, so
 * filling a gap here never writes to it.
 */
type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const objects = (value: unknown): Fields[] => Array.isArray(value) ? value.filter(isObject) : [];
/** Text on its own counts as a list of one. */
const texts = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(text).filter(Boolean);

/** The named fields that are present, each made safe. Missing ones stay missing. */
const present = (record: Fields, fields: readonly string[], fix: (value: unknown) => unknown): Fields =>
    Object.fromEntries(fields.filter(field => record[field] !== undefined).map(field => [field, fix(record[field])]));
const textOrNull = (value: unknown) => value === null ? null : text(value);

const ANALYSIS_LISTS: readonly (keyof JobAnalysis)[] = [
    'strengths', 'weaknesses', 'tailoringInstructions', 'resumeTailoringInstructions',
    'coverLetterTailoringInstructions', 'recommendedBlockIds', 'selectedAcademicEvidence',
];
const REVIEW_LISTS: readonly (keyof CoverLetterCritique)[] = ['feedback', 'strengths', 'hallucinationAlerts'];
const POSTING_TEXTS: readonly (keyof DistilledJob)[] = [
    'location', 'salaryRange', 'referenceCode', 'canonicalTitle', 'aiBanReason', 'recipientName', 'recipientTitle',
];

/** A letter review. One with no feedback list is still a review. */
export const toSafeReview = <T>(review: T): T => isObject(review) ? { ...review, ...present(review, REVIEW_LISTS, texts) } : review;

/** The score is left alone: a job without one is scored again as soon as it is opened. */
export const toSafeAnalysis = (analysis: unknown, job?: Pick<SavedJob, 'position' | 'company'>): JobAnalysis => {
    const record = isObject(analysis) ? analysis : {};
    const posting = isObject(record.distilledJob) ? record.distilledJob : { roleTitle: job?.position, companyName: job?.company };
    return {
        ...record,
        ...present(record, ANALYSIS_LISTS, texts),
        ...present(record, ['reasoning'], text),
        distilledJob: {
            ...posting,
            ...present(posting, POSTING_TEXTS, textOrNull),
            ...present(posting, ['coverLetterHooks'], texts),
            ...present(posting, ['requiredSkills'], skills => objects(skills).filter(skill => text(skill.name)).map(skill => ({ ...skill, name: text(skill.name) }))),
            roleTitle: text(posting.roleTitle),
            companyName: text(posting.companyName),
            applicationDeadline: text(posting.applicationDeadline) || null,
            keySkills: texts(posting.keySkills),
            coreResponsibilities: texts(posting.coreResponsibilities),
        },
    };
};

export const toSafeJob = (job: SavedJob): SavedJob => !job.analysis && !job.tailoredResumes && !job.tailoredSummary && !job.coverLetterCritique ? job : {
    ...job,
    ...(job.analysis && { analysis: toSafeAnalysis(job.analysis, job) }),
    ...(job.coverLetterCritique && { coverLetterCritique: toSafeReview(job.coverLetterCritique) }),
    ...(job.tailoredSummary && { tailoredSummary: text(job.tailoredSummary) }),
    // Without a usable list, the entry's own bullets are shown.
    ...(job.tailoredResumes && {
        tailoredResumes: Object.fromEntries(Object.entries(job.tailoredResumes).map(([id, bullets]) => [id, toTextList(bullets)] as const).filter(([, bullets]) => bullets.length > 0)),
    }),
};

export const toSafeTranscript = (transcript: unknown): Transcript => {
    const record = isObject(transcript) ? transcript : {};
    return {
        ...record,
        ...present(record, ['studentName', 'university', 'program', 'credentialType'], textOrNull),
        semesters: objects(record.semesters).map(semester => ({
            ...semester,
            term: text(semester.term),
            courses: objects(semester.courses).map(course => ({
                ...course,
                ...present(course, ['term'], textOrNull),
                code: text(course.code),
                title: text(course.title),
                grade: text(course.grade),
                credits: Number(course.credits) || 0,
            })),
        })),
    } as unknown as Transcript;
};

/** Entries with their named text fields filled in. A missing ID gets the same one on every read. */
const entries = (value: unknown, fields: readonly string[]): Fields[] => !Array.isArray(value) ? [] : value.flatMap((item: unknown, index) => isObject(item) ? [{
    ...item,
    id: text(item.id) || `entry-${index}`,
    ...Object.fromEntries(fields.map(field => [field, text(item[field])])),
}] : []);

const toSafeContext = (context: Fields): CandidateProfileContext => ({
    ...context,
    signals: entries(context.signals, ['value']),
    stories: entries(context.stories, ['text']).map(story => ({
        ...story,
        tags: texts(story.tags),
        ...present(story, ['result'], text),
        ...present(story, ['skills'], texts),
        ...present(story, ['from'], from => isObject(from) ? { ...from, ...present(from, ['id', 'code', 'term'], text) } : undefined),
    })),
    ...present(context, ['facts'], facts => entries(facts, ['value']).map(fact => ({ ...fact, tags: texts(fact.tags) }))),
    ...present(context, ['insights'], insights => entries(insights, ['value'])),
    ...present(context, ['currentBlockIds'], texts),
    ...(isObject(context.education) && { education: { ...context.education, courses: entries(context.education.courses, ['code', 'title']) } }),
    ...(isObject(context.availability) && {
        availability: {
            ...context.availability,
            relocation: text(context.availability.relocation) || 'depends',
            startTiming: text(context.availability.startTiming) || 'flexible',
            workArrangements: texts(context.availability.workArrangements),
            employmentTypes: texts(context.availability.employmentTypes),
        },
    }),
} as unknown as CandidateProfileContext);

/** Everything but the blocks, which are made safe as they are read. */
export const toSafeProfile = (profile: ResumeProfile): ResumeProfile => {
    const { candidateProfile, ...rest } = profile as unknown as Fields;
    return {
        ...rest,
        ...present(rest, ['formAnswers'], answers => entries(answers, ['question', 'answer']).map(answer => ({ ...answer, ...present(answer, ['note'], text) }))),
        ...present(rest, ['suggestedUpdates'], updates => entries(updates, ['suggestion', 'impact', 'source'])),
        ...(isObject(candidateProfile) && { candidateProfile: toSafeContext(candidateProfile) }),
    } as unknown as ResumeProfile;
};
