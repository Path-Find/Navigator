import type {
    CandidateEducationContext,
    CandidateEducationCourse,
    CandidateProfileContext,
    CandidateProfileFact,
    CandidateProfileFactStatus,
    CandidateProfileInsight,
    CandidateProfileInsightSuggestion,
    CandidateStory,
    ExperienceBlock,
    ResumeProfile,
} from '../modules/resume/types';
import type { CustomSkill } from '../modules/skills/types';
import { realEvidence } from '../modules/skills/skillUtils';
import type { Transcript } from '../modules/grad/types';
import { getCourseCompletionStatus } from '../modules/grad/types';
import { comparable, termKey } from '../modules/grad/utils/termKey';
import { AI_CONTEXT_BUDGETS, GENERIC_SKILL_WORDS } from './ai/contextBudgets';

const STOP_WORDS = new Set([
    'about', 'after', 'also', 'before', 'between', 'candidate', 'experience',
    'from', 'have', 'into', 'more', 'role', 'that', 'their', 'this', 'with',
]);

const normalize = (value: string): string[] => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(term => term.length >= 4 && !STOP_WORDS.has(term));

const hashContext = (value: string): string => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
};

export const getCandidateProfileSourceVersion = (profile?: ResumeProfile | null): string => {
    if (!profile) return 'none';
    const source = JSON.stringify({
        blocks: profile.blocks
            .filter(block => block.isVisible !== false)
            .map(({ id, type, title, organization, dateRange, bullets, narrativeContext }) => ({
                id,
                type,
                title,
                organization,
                dateRange,
                bullets,
                narrativeContext,
            })),
        currentBlockIds: profile.candidateProfile?.currentBlockIds || [],
    });
    return `${profile.importRevision || 0}:${hashContext(source)}`;
};

const courseTermKey = (term: string): string => termKey(term, term.match(/\d{4}/)?.[0]);

/** Courses with this code, in this term if given. Withdrawn ones prove nothing, so they don't count. */
export const findCourses = (courses: CandidateEducationCourse[], code: string, term?: string): CandidateEducationCourse[] => courses.filter(course =>
    course.status !== 'withdrawn' && comparable(course.code) === comparable(code) && (!term || courseTermKey(course.term) === courseTermKey(term)));

export const formatCourse = ({ title, code, term, status }: CandidateEducationCourse): string =>
    `${title} (${code}, ${term}${status === 'upcoming' ? ', not yet completed' : ''})`;

/** Where a story happened, or an empty string if that is hidden or gone. Without a course list, only the code is known. */
const formatStoryOrigin = ({ from }: CandidateStory, blocks: ExperienceBlock[], courses?: CandidateEducationCourse[]): string => {
    if (from?.type === 'entry') {
        const entry = blocks.find(block => block.id === from.id && block.isVisible !== false);
        return entry ? [entry.title, entry.organization].filter(Boolean).join(' at ') : '';
    }
    if (from?.type !== 'course') return '';
    if (!courses) return `course ${from.code}, ${from.term}`;
    const [course] = findCourses(courses, from.code, from.term);
    return course ? `course ${formatCourse(course)}` : '';
};

/** A story as an AI reads it. */
export const formatStory = (story: CandidateStory, blocks: ExperienceBlock[], courses?: CandidateEducationCourse[]): string => {
    const origin = formatStoryOrigin(story, blocks, courses);
    return [
        story.text,
        story.result ? `Result: ${story.result}` : '',
        story.skills?.length ? `[skills: ${story.skills.join(', ')}]` : '',
        story.tags.length ? `[tags: ${story.tags.join(', ')}]` : '',
        origin ? `[from: ${origin}]` : '',
    ].filter(Boolean).join(' ');
};

/** How many different words of the story the job also uses; tags and skills count double. */
const storyRelevance = (story: CandidateStory, jobTerms: Set<string>): number => {
    const matches = (value: string) => new Set(normalize(value).filter(term => jobTerms.has(term))).size;
    return matches(`${story.text} ${story.result ?? ''}`) + 2 * matches([...story.tags, ...(story.skills ?? [])].join(' '));
};

const profileFactMatchesJob = (fact: CandidateProfileFact, jobContext: string): boolean => {
    if (!jobContext.trim() || fact.tags.length === 0) return true;
    const jobTerms = new Set(normalize(jobContext));
    return fact.tags.some(tag => normalize(tag).some(term => jobTerms.has(term)))
        || normalize(fact.value).some(term => jobTerms.has(term));
};

const textMatchesJob = (value: string, jobContext: string): boolean => {
    if (!jobContext.trim()) return true;
    const jobTerms = new Set(normalize(jobContext));
    return normalize(value).some(term => jobTerms.has(term));
};

// Whole words, or "registration" and "logistics" would ask for GIS. ArcGIS and QGIS still do.
const EDUCATION_SUBJECTS: RegExp[] = [
    /\b(?:geomatics|\w*gis|geospatial|spatial)\b/i,
    /\b(?:qualitative|research\w*|interview\w*)\b/i,
    /\b(?:urbanization|urban|city|cities)\b/i,
    /\b(?:planning|planners?|land use|developments?)\b/i,
    /\b(?:transportation|transit|mobility)\b/i,
];

/** Whether both are about one of the subjects that go by several names. */
export const sharesSubject = (courseText: string, jobText: string): boolean =>
    EDUCATION_SUBJECTS.some(subject => subject.test(courseText) && subject.test(jobText));

/** Pass the course's title, not its code: "PLAN" and "2000" are in too many postings. */
export const educationCourseMatchesJob = (courseText: string, jobContext: string): boolean => {
    if (!jobContext.trim()) return true;
    const courseTerms = normalize(courseText);
    const jobTerms = normalize(jobContext);
    if (courseTerms.some(term => jobTerms.includes(term))) return true;
    return sharesSubject(courseText, jobContext);
};

export const getCandidateProfileContext = (profile?: ResumeProfile | null): CandidateProfileContext | null => {
    const context = profile?.candidateProfile;
    if (!context) return null;
    if (
        context.signals.length === 0
        && context.stories.length === 0
        && !(context.facts || []).some(fact => fact.status === 'confirmed')
        && !(context.education?.courses || []).some(course => course.status !== 'withdrawn')
        && !context.availability
        && !(context.currentBlockIds || []).length
        && !(context.insights || []).some(insight => insight.status === 'confirmed')
    ) return null;
    return context;
};

/**
 * Finds cautious, reusable observations from visible resume structure. These
 * are suggestions for the user to review, not facts for an AI prompt.
 */
export const deriveCandidateProfileInsights = (profile?: ResumeProfile | null): CandidateProfileInsightSuggestion[] => {
    if (!profile) return [];

    const sourceVersion = getCandidateProfileSourceVersion(profile);
    const visibleBlocks = profile.blocks.filter(block => block.isVisible !== false);
    const hasWorkExperience = visibleBlocks.some(block => block.type === 'work');
    const hasAcademicEvidence = visibleBlocks.some(block => block.type === 'education' || block.type === 'project');
    const currentBlockIds = new Set(profile.candidateProfile?.currentBlockIds || []);
    const currentEducationBlock = visibleBlocks.find(block => {
        if (block.type !== 'education') return false;
        if (currentBlockIds.has(block.id)) return true;
        const educationText = [block.dateRange, block.title, ...block.bullets].filter(Boolean).join(' ');
        return /present|current|ongoing|in progress|expected/i.test(educationText);
    });

    const insights: CandidateProfileInsightSuggestion[] = [];
    if (!hasWorkExperience && hasAcademicEvidence) {
        insights.push({
            key: 'possible_first_role',
            value: 'You may be early in your career or preparing for your first professional role.',
            reason: 'Your visible resume includes education or project evidence but no work-experience block.',
            source: 'resume',
            sourceVersion,
        });
    }
    if (currentEducationBlock) {
        const educationLabel = [currentEducationBlock.title, currentEducationBlock.organization].filter(Boolean).join(' at ');
        insights.push({
            key: 'current_education',
            value: educationLabel
                ? `You may currently be studying ${educationLabel}.`
                : 'You may currently be studying or completing an education program.',
            reason: educationLabel
                ? `Your resume lists ${educationLabel} with dates that appear current or ongoing.`
                : 'Your resume includes education dates that appear current or ongoing.',
            source: 'resume',
            sourceVersion,
        });
    }
    return insights;
};

const formatConfirmedInsight = (insight: CandidateProfileInsight): string => {
    if (insight.key === 'current_education') {
        return insight.value
            .replace(/^You may currently be studying or completing /, 'Currently studying or completing ')
            .replace(/^You may currently be studying /, 'Currently studying ');
    }
    if (insight.key === 'possible_first_role') {
        return insight.value.replace(/^You may be /, 'The user is ');
    }
    return insight.value;
};

/**
 * Formats only approved, reusable candidate context for an AI call. Stories are
 * filtered against the job signal so a strong answer from another context does
 * not become unnecessary prompt weight.
 */
export const formatCandidateProfileContext = (
    profile?: ResumeProfile | null,
    jobContext = '',
    maxStories: number = AI_CONTEXT_BUDGETS.profileStories,
    courses: CandidateEducationCourse[] | undefined = profile?.candidateProfile?.education?.courses,
    /** The job alone, when `jobContext` also lists the user's own program or courses: those would match every course. */
    courseContext = jobContext,
): string => {
    const context = getCandidateProfileContext(profile);
    if (!context) return '';
    const sourceVersion = getCandidateProfileSourceVersion(profile);

    const signals = context.signals
        .filter(signal => textMatchesJob(`${signal.key} ${signal.value}`, jobContext))
        .map(signal => `- ${signal.key}: ${signal.value}`)
        .join('\n');
    const confirmedInsights = (context.insights || [])
        .filter((insight: CandidateProfileInsight) => insight.status === 'confirmed' && insight.sourceVersion === sourceVersion)
        .filter(insight => textMatchesJob(`${insight.key} ${insight.value}`, jobContext))
        .map(insight => `- ${insight.key}: ${formatConfirmedInsight(insight)}`)
        .join('\n');
    const confirmedFacts = (context.facts || [])
        .filter(fact => fact.status === 'confirmed' && profileFactMatchesJob(fact, jobContext))
        .slice(0, AI_CONTEXT_BUDGETS.profileFacts)
        .map(fact => `- ${fact.value}`)
        .join('\n');
    const currentBlocks = profile?.blocks
        .filter(block => context.currentBlockIds?.includes(block.id))
        .filter(block => textMatchesJob(`${block.title} ${block.organization} ${block.dateRange}`, jobContext))
        .map(block => `- Current: ${block.title}${block.organization ? ` at ${block.organization}` : ''}${block.dateRange ? ` (${block.dateRange})` : ''}`)
        .join('\n') || '';
    const education = context.education;
    const educationCourses = education
        ? education.courses
            .filter(course => course.status !== 'withdrawn')
            .filter(course => educationCourseMatchesJob(course.title, courseContext))
            .slice(0, AI_CONTEXT_BUDGETS.educationCourses)
            .map(course => course.status === 'completed'
                ? `- Completed course: ${course.title} (${course.code})`
                : `- Upcoming coursework (not yet completed): ${course.title} (${course.code})`)
            .join('\n')
        : '';
    const educationContext = educationCourses
        ? `RELEVANT EDUCATION CONTEXT:\n- ${education?.program || 'Education program'} at ${education?.university || 'university'}\n${educationCourses}`
        : '';
    const availability = context.availability;
    const availabilityContext = availability && jobContext.trim()
        ? [
            availability.city ? `- Current city: ${availability.city}` : '',
            availability.workArrangements.length ? `- Preferred work arrangement: ${availability.workArrangements.join(', ')}` : '',
            availability.employmentTypes.length ? `- Employment types: ${availability.employmentTypes.join(', ')}` : '',
            `- Relocation: ${availability.relocation.replaceAll('_', ' ')}`,
            `- Start timing: ${availability.startTiming === 'specific_date' && availability.startDate ? `specific date ${availability.startDate}` : availability.startTiming.replaceAll('_', ' ')}`,
        ].filter(Boolean).join('\n')
        : '';
    const jobTerms = new Set(normalize(jobContext));
    const stories = context.stories
        .map(story => ({ story, relevance: storyRelevance(story, jobTerms) }))
        .filter(({ relevance }) => !jobContext.trim() || relevance > 0)
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, maxStories)
        .map(({ story }) => `- ${formatStory(story, profile?.blocks ?? [], courses)}`)
        .join('\n');

    return [
        signals ? `APPROVED CANDIDATE SIGNALS:\n${signals}` : '',
        confirmedInsights ? `CONFIRMED CANDIDATE INSIGHTS:\n${confirmedInsights}` : '',
        confirmedFacts ? `APPROVED PROFILE FACTS:\n${confirmedFacts}` : '',
        currentBlocks ? `CURRENT RESUME ENTRIES:\n${currentBlocks}` : '',
        educationContext,
        availabilityContext ? `APPROVED AVAILABILITY:\n${availabilityContext}` : '',
        stories ? `APPROVED CANDIDATE STORIES:\n${stories}` : '',
    ].filter(Boolean).join('\n\n');
};

export const createCandidateEducationContext = (
    transcript: Transcript,
    source: CandidateEducationContext['source'] = 'transcript'
): CandidateEducationContext => {
    const sourceVersion = String(transcript.dateUploaded || 0);
    return {
        university: transcript.university || 'University',
        ...(transcript.program ? { program: transcript.program } : {}),
        courses: transcript.semesters.flatMap(semester => semester.courses.map(course => ({
            id: `${semester.year}-${course.code}-${course.title}`,
            code: course.code,
            title: course.title,
            // Some imports write the year in the term as well.
            term: course.term || (/\d{4}/.test(semester.term) ? semester.term : `${semester.term} ${semester.year}`),
            status: getCourseCompletionStatus(course),
            source,
            sourceVersion,
            ...(course.grade ? { grade: course.grade } : {}),
        }))),
        source,
        sourceVersion,
        capturedAt: Date.now(),
    };
};

export const createCandidateProfileFact = (
    value: string,
    category: CandidateProfileFact['category'],
    tags: string[],
    source: CandidateProfileFact['source'],
    sourceLabel: string,
    sourceVersion: string,
    status: CandidateProfileFactStatus = 'confirmed',
    existingId?: string,
): CandidateProfileFact => ({
    id: existingId || crypto.randomUUID(),
    category,
    value: value.trim(),
    tags: [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))],
    source,
    sourceLabel,
    sourceVersion,
    status,
    updatedAt: Date.now(),
});

/** `pickedExperience` is the resume text chosen for the job: a skill named there counts, even if the posting never says it. */
export const formatVerifiedSkills = (skills: CustomSkill[], jobContext = '', pickedExperience = ''): string => {
    const jobTerms = new Set(normalize(jobContext));
    // normalize() drops short words, so match names like GIS or SQL as whole phrases.
    const toPhrase = (value: string) => ` ${value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
    const jobPhrases = toPhrase(jobContext);
    const pickedPhrases = toPhrase(pickedExperience);
    // Rank before cutting to the limit, or an alphabetical list crowds out what the job asks for.
    const relevance = (skill: CustomSkill): number => {
        // "SQL (Structured Query Language)" is usually written as just "SQL".
        const names = [skill.name, skill.name.replace(/\(.*?\)/g, '')].map(toPhrase).filter(name => name.trim().length >= 2);
        if (names.some(name => jobPhrases.includes(name))) return 4;
        if (names.some(name => pickedPhrases.includes(name))) return 3;
        if (normalize(skill.name).some(term => jobTerms.has(term) && !GENERIC_SKILL_WORDS.has(term))) return 2;
        // One shared word in the evidence ("staff") is a coincidence; two is a link.
        const shared = new Set(normalize(realEvidence(skill)).filter(term => jobTerms.has(term) && !GENERIC_SKILL_WORDS.has(term)));
        return shared.size >= 2 ? 1 : 0;
    };
    const relevantSkills = skills
        .map(skill => ({ skill, score: relevance(skill) }))
        .filter(({ score }) => !jobContext.trim() || score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, AI_CONTEXT_BUDGETS.verifiedSkills)
        .map(({ skill }) => skill);

    if (relevantSkills.length === 0) return '';
    return [
        'VERIFIED SKILLS:',
        ...relevantSkills.map(skill => {
            const evidence = realEvidence(skill);
            return `- ${skill.name} (${skill.proficiency})${evidence ? `: ${evidence}` : ''}`;
        }),
    ].join('\n');
};

export const formatJourneyContext = (journey?: string | null): string => {
    const labels: Record<string, string> = {
        student: 'The user has identified as a student; use academic and project evidence when relevant.',
        'career-changer': 'The user has identified as changing careers; explain transferable evidence and avoid pretending the transition is already complete.',
        employed: 'The user has identified as employed and exploring growth; emphasize progression and scope when supported.',
        exploring: 'The user is exploring career options; avoid overcommitting to one career path.',
        'job-hunter': 'The user is actively job searching; keep the application focused and practical.',
    };
    return journey && labels[journey] ? `USER JOURNEY SIGNAL:\n- ${labels[journey]}` : '';
};

export const createCandidateStory = (
    text: string,
    source: CandidateStory['source'],
    tags: string[],
    question?: string
): CandidateStory => ({
    id: crypto.randomUUID(),
    text: text.trim(),
    tags: [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))],
    source,
    ...(question ? { question } : {}),
    approvedAt: Date.now(),
});

export const createCandidateProfileInsight = (
    suggestion: CandidateProfileInsightSuggestion,
    status: CandidateProfileInsight['status'],
    existingId?: string,
    sourceVersion = suggestion.sourceVersion
): CandidateProfileInsight => ({
    ...suggestion,
    id: existingId || crypto.randomUUID(),
    status,
    updatedAt: Date.now(),
    sourceVersion,
});
