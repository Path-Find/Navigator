import { KNOWN_AI_BAN_EMPLOYERS } from "../../data/knownAiBanEmployers";
import type {
    ResumeProfile,
    CustomSkill,
    DistilledJob,
    JobRequirement,
    SavedJob,
    Transcript
} from "../../types";
import { getCourseCompletionStatus } from '../../modules/grad/types';
import { AI_CONTEXT_BUDGETS, GENERIC_SKILL_WORDS } from './contextBudgets';
import { formatResumeBlocks } from './resumeContext';

// Rules for reading a posting, choosing resume evidence and finishing a letter.
// No AI calls and no browser-only imports: the MCP server in `mcp/` runs this
// file in Node, so its results match the app's.

export const stringifyProfile = (profile: ResumeProfile, reference = '', maxBlocks: number = AI_CONTEXT_BUDGETS.resumeBlocks): string =>
    formatResumeBlocks(profile, reference, maxBlocks, true);

/** Student and early-career roles. Whole words, or "Internal" and "cooperation" would count; an "undergraduate degree" doesn't. */
const EARLY_CAREER = /student|\bintern(?:s|ships?)?\b|\bco-?ops?\b|new grad|\b(?:under)?graduates?\b(?! (?:degree|diploma|program|studies))|entry[- ]level|junior/;

/** False when there is nothing in any resume to score a job against. An account without one still loads an empty profile. */
export const hasResumeEvidence = (resumes: ResumeProfile[]): boolean => resumes.some(profile => stringifyProfile(profile));

export const deriveCoverLetterSignals = (profile: ResumeProfile, job?: DistilledJob): string[] => {
    const visibleBlocks = profile.blocks.filter(block => block.isVisible !== false);
    const hasWorkExperience = visibleBlocks.some(block => block.type === 'work');
    const hasEducationEvidence = visibleBlocks.some(block => block.type === 'education' || block.type === 'project');
    const currentBlockIds = new Set(profile.candidateProfile?.currentBlockIds || []);
    const hasCurrentEducation = visibleBlocks.some(block => {
        if (block.type !== 'education') return false;
        if (currentBlockIds.has(block.id)) return true;
        const educationText = [block.dateRange, block.title, ...block.bullets].filter(Boolean).join(' ');
        return /present|current|ongoing|in progress|expected/i.test(educationText);
    });
    const roleTitle = job?.roleTitle?.toLowerCase() || '';
    const isStudentOrEarlyCareerRole = EARLY_CAREER.test(roleTitle);
    const signals: string[] = [];

    if (!hasWorkExperience && (hasEducationEvidence || isStudentOrEarlyCareerRole)) {
        signals.push('POSSIBLE FIRST-PROFESSIONAL-ROLE SIGNAL: The visible resume has no work-experience block. Prioritize supported coursework, projects, volunteer leadership, and transferable evidence. Do not describe the candidate as inexperienced as a fact.');
    }

    if (isStudentOrEarlyCareerRole) {
        signals.push('EARLY-CAREER ROLE SIGNAL: This role appears aimed at a student or early-career candidate. Make the learning trajectory and relevant academic or project evidence useful without overclaiming seniority.');
    }

    if (hasCurrentEducation) {
        signals.push('CURRENT-EDUCATION SIGNAL: The resume dates suggest the candidate may be currently enrolled or completing an education program. Use relevant coursework or academic work when it helps, but do not imply the credential is complete unless the resume says so.');
    }

    return signals;
};

export const sanitizeInput = (text: string): string => {
    return text.replace(/BLOCK_ID:\s*[a-zA-Z0-9-]+/g, '')
        .replace(/\(BLOCK_ID:\s*[a-zA-Z0-9-]+\)/g, '');
};

const normalizeForContextMatch = (value: string): string => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type RequirementInput = JobRequirement | string;

const requirementText = (value: RequirementInput): string =>
    typeof value === 'string' ? value : value.text;

const contextMatchTerms = (values: RequirementInput[]): string[] => {
    const stopWords = new Set(['and', 'the', 'with', 'for', 'from', 'that', 'this', 'role', 'required', 'preferred', 'experience']);
    return [...new Set(values
        .flatMap(value => normalizeForContextMatch(requirementText(value)).split(' '))
        .filter(term => term.length >= 4 && !stopWords.has(term)))];
};

const matchesContextRequirement = (value: string, requirements: RequirementInput[]): boolean => {
    const normalizedValue = normalizeForContextMatch(value);
    const terms = contextMatchTerms(requirements);
    return terms.length > 0 && terms.some(term => normalizedValue.includes(term));
};

const COURSE_TERM_ALIASES: string[][] = [
    ['geomatics', 'gis', 'geospatial', 'spatial'],
    ['qualitative', 'research', 'interview'],
    ['urbanization', 'urban', 'city', 'cities'],
    ['planning', 'planner', 'land use', 'development'],
    ['transportation', 'transit', 'mobility'],
];

const matchesCourseRequirement = (courseText: string, requirements: RequirementInput[]): boolean => {
    if (matchesContextRequirement(courseText, requirements)) return true;
    const normalizedCourse = normalizeForContextMatch(courseText);
    const normalizedRequirements = requirements.map(requirement => normalizeForContextMatch(requirementText(requirement)));
    return COURSE_TERM_ALIASES.some(aliasGroup => {
        const courseMatchesAlias = aliasGroup.some(term => normalizedCourse.includes(term));
        const requirementMatchesAlias = normalizedRequirements.some(requirement => aliasGroup.some(term => requirement.includes(term)));
        return courseMatchesAlias && requirementMatchesAlias;
    });
};

// Words in an education requirement that don't name a subject: "related field" must not match "Field Methods".
const GENERIC_EDUCATION_WORDS = new Set(`academic accredited advanced and any are area asset bachelor bachelors candidate candidates certificate college combination
    complete completed completing completion course courses coursework current currently degree degrees diploma diplomas discipline education enrolled enrollment
    enrolment equivalent field fields for four graduate from has have high higher include includes including institution knowledge least level major master masters minimum must
    one other post postgraduate preferably program programme programs progress pursuing recognized related relevant required requirement requires school secondary
    similar some strong studies study subject such successful the their this three toward towards two undergraduate university will with working year years`.split(/\s+/));

const EDUCATION_ASK = /\bcoursework\b|\b(?:completed|relevant|related|university|college) courses?\b|(?:^|[^g] )courses in\b|\bdegrees?\b(?! of\b)|\bdiplomas?\b|\bbachelor|\bmaster['\u2019]?s\b|\bpost-?secondary\b|\bfield of study\b|\bcurrently enrol/i;

/** The subject an education requirement names, or an empty string for one like "Bachelor's degree or equivalent". */
const educationSubject = (requirement: RequirementInput): string => normalizeForContextMatch(requirementText(requirement)
    .split(/,|\b(?:and|with|plus)\b/i)
    // "and 5 years of project management experience" says nothing about what to have studied.
    .filter(part => EDUCATION_ASK.test(part) || !/\b(?:experience|years?|skills?|ability|knowledge)\b/i.test(part))
    .join(' '))
    .split(' ')
    .filter(word => word.length > 2 && !GENERIC_EDUCATION_WORDS.has(word))
    .join(' ');

/** Asks for courses themselves, or for studies still under way, so a degree on the resume doesn't answer it. */
const ASKS_FOR_COURSES = /\bcourse(?:s|work)?\b|\bcurrently enrol|\bpursuing\b|\bin progress\b|\bworking towards?\b/i;

/** The sentences of a posting that ask for education, for use before the posting has been parsed. */
export const findEducationRequirements = (posting: string): JobRequirement[] => posting
    .replace(/([a-z]{3}|\))\.\s+/g, '$1\n')
    .split(/\n|;|\u2022/)
    .filter(sentence => EDUCATION_ASK.test(sentence))
    .map(text => ({ text: text.trim(), category: 'education', priority: 'required' }));

const REQUIREMENT_CATEGORIES = new Set<JobRequirement['category']>([
    'skill', 'education', 'coursework', 'experience', 'hard_gate', 'other'
]);
const REQUIREMENT_PRIORITIES = new Set<JobRequirement['priority']>([
    'required', 'preferred', 'hard_gate'
]);

const normalizeRequirement = (
    value: unknown,
    fallbackCategory: JobRequirement['category'],
    fallbackPriority: JobRequirement['priority']
): JobRequirement | null => {
    const rawText = typeof value === 'string'
        ? value
        : value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string'
            ? (value as { text: string }).text
            : '';
    const text = rawText.trim();
    if (!text) return null;

    const rawCategory = value && typeof value === 'object' ? (value as { category?: unknown }).category : undefined;
    const rawPriority = value && typeof value === 'object' ? (value as { priority?: unknown }).priority : undefined;
    const category = typeof rawCategory === 'string' && REQUIREMENT_CATEGORIES.has(rawCategory as JobRequirement['category'])
        ? rawCategory as JobRequirement['category']
        : fallbackCategory;
    const priority = category === 'hard_gate'
        ? 'hard_gate'
        : typeof rawPriority === 'string' && REQUIREMENT_PRIORITIES.has(rawPriority as JobRequirement['priority'])
            ? rawPriority as JobRequirement['priority']
            : fallbackPriority;

    return { text, category, priority };
};

export const normalizeJobRequirements = (rawJob: Record<string, unknown>): Pick<DistilledJob, 'requirements' | 'educationRequirements' | 'courseworkRequirements' | 'experienceRequirements' | 'hardGates' | 'preferredRequirements'> => {
    const requirements: JobRequirement[] = [];
    const add = (value: unknown, category: JobRequirement['category'], priority: JobRequirement['priority']) => {
        const normalized = normalizeRequirement(value, category, priority);
        if (normalized) requirements.push(normalized);
    };

    if (Array.isArray(rawJob.requirements)) {
        rawJob.requirements.forEach(value => add(value, 'other', 'required'));
    }
    if (Array.isArray(rawJob.educationRequirements)) {
        rawJob.educationRequirements.forEach(value => add(value, 'education', 'required'));
    }
    if (Array.isArray(rawJob.courseworkRequirements)) {
        rawJob.courseworkRequirements.forEach(value => add(value, 'coursework', 'required'));
    }
    if (Array.isArray(rawJob.experienceRequirements)) {
        rawJob.experienceRequirements.forEach(value => add(value, 'experience', 'required'));
    }
    if (Array.isArray(rawJob.hardGates)) {
        rawJob.hardGates.forEach(value => add(value, 'hard_gate', 'hard_gate'));
    }
    if (Array.isArray(rawJob.preferredRequirements)) {
        rawJob.preferredRequirements.forEach(value => add(value, 'other', 'preferred'));
    }

    // The lists below repeat entries from `requirements`, so the first one wins: otherwise a
    // preferred degree comes back as a required one. A hard gate always wins.
    const byText = new Map<string, JobRequirement>();
    for (const requirement of requirements) {
        const key = requirement.text.toLowerCase();
        if (!byText.has(key) || (requirement.priority === 'hard_gate' && byText.get(key)?.priority !== 'hard_gate')) byText.set(key, requirement);
    }
    const uniqueRequirements = [...byText.values()];
    const textFor = (predicate: (requirement: JobRequirement) => boolean) => uniqueRequirements
        .filter(predicate)
        .map(requirement => requirement.text);

    return {
        requirements: uniqueRequirements,
        educationRequirements: textFor(requirement => requirement.category === 'education'),
        courseworkRequirements: textFor(requirement => requirement.category === 'coursework'),
        experienceRequirements: textFor(requirement => requirement.category === 'experience'),
        hardGates: textFor(requirement => requirement.priority === 'hard_gate'),
        preferredRequirements: textFor(requirement => requirement.priority === 'preferred'),
    };
};

const getJobRequirements = (parsedJob: DistilledJob): JobRequirement[] =>
    normalizeJobRequirements(parsedJob as unknown as Record<string, unknown>).requirements || [];

/**
 * Return only explicit eligibility gates from the posting. These are shown to
 * the user for confirmation; Navigator must never infer whether the user meets
 * one from their resume or profile.
 */
export const getHardEligibilityRequirements = (parsedJob: DistilledJob): string[] =>
    [...new Set(getJobRequirements(parsedJob)
        .filter(requirement => requirement.priority === 'hard_gate')
        .map(requirement => requirement.text))];

const getRequirementTexts = (parsedJob: DistilledJob, category: JobRequirement['category']): JobRequirement[] =>
    getJobRequirements(parsedJob).filter(requirement => requirement.category === category);

export interface JobCandidateContext {
    prompt: string;
    academicEvidence: string[];
    hasGrounding: boolean;
}

/**
 * Select only candidate context that answers a requirement raised by the parsed job.
 * The visible resume remains baseline scoring evidence because omitted resume text
 * must not be treated as proof that the candidate lacks something.
 */
export const buildJobCandidateContext = (
    resumes: ResumeProfile[],
    userSkills: CustomSkill[],
    transcript: Transcript | null | undefined,
    parsedJob: DistilledJob
): JobCandidateContext => {
    const resumeContext = resumes.map(profile => stringifyProfile(profile, '', AI_CONTEXT_BUDGETS.broadResumeBlocks)).filter(Boolean).join('\n---\n');
    const jobRequirements = getJobRequirements(parsedJob);
    const jobSkillText = [
        ...(parsedJob.keySkills || []),
        ...(parsedJob.requiredSkills || []).map(skill => skill.name),
        ...(parsedJob.coreResponsibilities || []),
        ...jobRequirements
            .filter(requirement => requirement.category === 'skill' || requirement.category === 'experience')
            .map(requirement => requirement.text),
    ].join(' ');

    // The term matcher ignores words under four letters, which would drop GIS, SQL
    // or AWS, so also look for the skill's whole name in the posting.
    const jobSkillPhrases = ` ${normalizeForContextMatch(jobSkillText)} `;
    const relevantSkills = userSkills.filter(skill => {
        const name = normalizeForContextMatch(skill.name);
        // "management" in a posting says nothing about inventory management.
        const distinctive = name.split(' ').filter(word => !GENERIC_SKILL_WORDS.has(word)).join(' ');
        return (name.length >= 2 && jobSkillPhrases.includes(` ${name} `))
            || matchesContextRequirement(distinctive, [jobSkillText]);
    });
    const skillsContext = relevantSkills.length > 0
        ? `ADDITIONAL SKILLS RELEVANT TO THIS JOB:\n${relevantSkills.map(skill => `- ${skill.name}: ${skill.proficiency}`).join('\n')}`
        : '';

    const educationBlocks = resumes
        .flatMap(resume => resume.blocks)
        .filter(block => block.isVisible && block.type === 'education')
        .map(block => `${block.title} at ${block.organization} (${block.dateRange})\n${block.bullets.join('\n')}`);
    const hasMatchingEducationBlock = educationBlocks.some(block =>
        matchesContextRequirement(block, getRequirementTexts(parsedJob, 'education'))
    );
    const academicEvidence: string[] = [];

    const courseworkRequirements = getRequirementTexts(parsedJob, 'coursework');
    const educationRequirements = getRequirementTexts(parsedJob, 'education');
    const roleText = [parsedJob.roleTitle, parsedJob.category, ...(parsedJob.keySkills || []), ...(parsedJob.coreResponsibilities || [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    const isAcademicOrEarlyCareerRole = EARLY_CAREER.test(roleText);

    // Courses can also show education the resume doesn't, but only in the subject the posting names.
    const educationForCourses = educationRequirements.filter(requirement => ASKS_FOR_COURSES.test(requirement.text)
        || !educationBlocks.some(block => matchesContextRequirement(block, [educationSubject(requirement)])));
    const educationSubjects = educationForCourses.map(educationSubject).filter(Boolean);
    const courseMatchRequirements: RequirementInput[] = courseworkRequirements.length ? courseworkRequirements
        : isAcademicOrEarlyCareerRole ? [jobSkillText]
            : educationSubjects.length ? educationSubjects
                // "Relevant coursework" or "currently pursuing a degree": relevant means relevant to the job.
                : educationRequirements.some(requirement => ASKS_FOR_COURSES.test(requirement.text)) ? [jobSkillText] : [];

    if (transcript && courseMatchRequirements.length) {
        const matchingCourses = transcript.semesters
            .flatMap(semester => semester.courses)
            .filter(course => matchesCourseRequirement(`${course.code} ${course.title}`, courseMatchRequirements))
            .filter(course => getCourseCompletionStatus(course) === 'completed')
            .map(course => `${course.title} (${course.code})${course.grade ? ` — ${course.grade}` : ''}`);
        academicEvidence.push(...matchingCourses.slice(0, 5));

        // Upcoming courses can show relevant preparation, but must never look
        // like completed coursework. Withdrawn courses are omitted entirely.
        if (matchingCourses.length < 5) {
            const upcomingCourses = transcript.semesters
                .flatMap(semester => semester.courses)
                .filter(course => getCourseCompletionStatus(course) === 'upcoming')
                .filter(course => matchesCourseRequirement(`${course.code} ${course.title}`, courseMatchRequirements))
                .map(course => `Upcoming coursework (not yet completed): ${course.title} (${course.code})`);
            academicEvidence.push(...upcomingCourses.slice(0, 5 - matchingCourses.length));
        }
    }

    if (transcript && (educationRequirements.length || isAcademicOrEarlyCareerRole) && !hasMatchingEducationBlock) {
        const programText = [transcript.credentialType, transcript.program, transcript.university]
            .filter(Boolean)
            .join(' at ');
        if (programText && ((isAcademicOrEarlyCareerRole && transcript.program)
            || matchesContextRequirement(programText, educationRequirements))) {
            const unfinished = transcript.semesters.some(semester => semester.courses.some(course => getCourseCompletionStatus(course) === 'upcoming'));
            academicEvidence.push(unfinished ? `${programText} (some courses not yet completed)` : programText);
        }
    }

    const academicContext = academicEvidence.length > 0
        ? `ACADEMIC EVIDENCE SELECTED FOR THIS JOB:\n${academicEvidence.map(item => `- ${item}`).join('\n')}`
        : '';
    const sections = [
        resumeContext ? `VISIBLE RESUME EVIDENCE:\n${resumeContext}` : '',
        skillsContext,
        academicContext,
    ].filter(Boolean);

    return {
        prompt: sections.join('\n\n'),
        academicEvidence: [...new Set(academicEvidence)],
        hasGrounding: Boolean(resumeContext || skillsContext || academicContext),
    };
};

/** Format the parsed job signal for downstream prompts without re-sending the raw posting. */
export const formatParsedJobContext = (
    parsedJob: DistilledJob,
    academicEvidence: string[] = []
): string => {
    const requirements = getJobRequirements(parsedJob);
    const requirementLines = requirements.map(requirement =>
        `- [${requirement.priority}] ${requirement.category}: ${requirement.text}`
    );

    return [
    `Role: ${parsedJob.roleTitle} at ${parsedJob.companyName}`,
    parsedJob.keySkills?.length ? `Key Skills Required: ${parsedJob.keySkills.join(', ')}` : '',
    parsedJob.coreResponsibilities?.length
        ? `Core Responsibilities:\n${parsedJob.coreResponsibilities.map(item => `- ${item}`).join('\n')}`
        : '',
    parsedJob.coverLetterHooks?.length
        ? `Cover Letter Hooks:\n${parsedJob.coverLetterHooks.map(item => `- ${item}`).join('\n')}`
        : '',
    requirementLines.length ? `Structured Requirements:\n${requirementLines.join('\n')}` : '',
    academicEvidence.length
        ? `Relevant Academic Evidence:\n${academicEvidence.map(item => `- ${item}`).join('\n')}`
        : '',
    ].filter(Boolean).join('\n');
};

// Deterministic AI-ban check — runs before any AI call so it can't be missed.
// Missing a real ban is worse than a false warning, so AI mentioned next to applying counts as a ban
// unless it is clearly something else. Extend what is clearly something else, not the wording of bans.
// An LLM is also a law degree, so on its own it only counts as AI when something is done with it.
const AI = String.raw`\b(?:ai|artificial intelligence|chat ?gpt|gpt|gemini|chat ?bots?|gen(?:erative)?[- ]?ai|copilot|(?:large )?language models?|llms|llm[- ](?:generated|written|assisted|tools?)|(?:us(?:e|ing) (?:of )?|by |with )(?:an? |another |any )?llm|or (?:an? |another |any (?:other )?)?llm)\b`;
const MENTIONS_AI = new RegExp(AI, 'i');
const NOT = String.raw`(?:\b(?:not(?! only| just| afraid)|never|neither|nor|cannot|nobody|no one|without|avoid|refrain from|prohibit\w*|forbid\w*|ban|bans|banned)\b|n['’]t\b)`;

/** Bans whatever they are about. */
const BANS = new RegExp([
    `${NOT} (?!(?:just|only)\\b)(?:\\w+ ){0,3}?(?:us(?:e|ed|ing)|utili[sz]\\w+|employ|rely\\w*|submit\\w*|consider|copy|paste|accept)\\b.{0,30}?${AI}`,
    `${AI}.{0,60}?\\b(?:(?:is|are|be) (?:\\w+ly )?(?:prohibited|forbidden|banned|barred|disallowed|unacceptable)|(?:not|never|n['’]t)(?: be)? (?:permitted|allowed|accept\\w+|tolerated)|(?:(?:may|must|should|can|shall)(?: not|n['’]t)|cannot|not to|never)(?: to)? be used)\\b(?! (?:uses?|practices)\\b)`,
    `\\bno (?:use of )?(?:any )?${AI}(?:\\W*$|[- ](?:generated|written|assist\\w*|help)|.{0,20}?\\b(?:allowed|permitted|please)\\b)`,
    // Without a mention of AI.
    String.raw`\bapplications? (?:must|should) (?:be|remain) (?:\w+ ){0,3}?original\b(?! (?:cop|doc|transcript|certificat))|\boriginal work\b.{0,30}\b(?:without|no)\b.{0,20}\bassistance\b`,
].join('|'), 'i');

/** What someone does or sends to get a job. */
const APPLYING = /\b(?:applications?|applying|apply (?:for|to|by|now|online|today|here|with)|applicants?|candidates?|candidacy|r[eé]sum[eé]s?|cvs?|cover letters?|interviews?|assessments?|submi(?:t|ts|tted|tting|ssions?)|responses?|answers?|screening|exercises?|take-home|exams?|examinations?|(?:the|this|your|our|any|written|online|during) (?:\w+ )?test(?:s|ing)?|tests? (?:is|are|will)|writing samples?|statements?|yourself|(?:screening|supplementary|application|following|these|our|the) questions|competition|hir(?:e|es|ed|ing)|recruit\w*|selection|cheat\w*|suspect\w*|honest\w*|(?:your|their|his|her) own)\b/i;

/** What only an employer does: screening or choosing applicants, and running the hiring. */
const CHOOSE = String.raw`\b(?:screen|short-?list|select|rank|scor|assess|evaluat|review|read|sort|filter|match|suggest|identif)`;
const CHOOSING = `(?:\\blook at|${CHOOSE}(?:e|s|es|y|ies|ing|ying|ion|ment)?)\\b`;
const APPLICANTS = String.raw`(?:applicants?|candidates?|applications?|r[eé]sum[eé]s?|cvs?|submissions?|cover letters?|answers?|responses?|interviews?)\b`;
const CHOOSING_APPLICANTS = `(?:\\bdecid\\w* (?:whom?|which)\\b|${CHOOSING}(?:\\W+(?:and |or )?${CHOOSING})*(?: of| for)?(?: (?!and\\b|or\\b)[\\w-]+){0,3}? ${APPLICANTS})`;
const HIRING = String.raw`\b(?:screening|short-?listing|selection|ranking|evaluation|hiring|recruit(?:ing|ment|ers?)|(?:assessment|interview) (?:process|decisions?))\b`;
/** Then it's the applicant's use after all. */
const APPLICANT_DOES = String.raw`\b(?:if|i|you|who|anyone|someone|please|applicants?|candidates?)\b`;
const WRITTEN = String.raw`(?:generated|written|created|prepared|produced|drafted|completed)\b`;
const RULE = String.raw`\b(?:(?:may|must|should|can)(?: not|n['’]t)|cannot|prohibit|forbid|banned|(?:not|never)(?: be)? (?:permitted|allowed|accept|tolerat)|disqualif|reject|remov|withdr|result|lead|fail|discourag|unaccept|by (?:an? |any |the )?(?:applicants?|candidates?|you)\b)`;

/** Never the applicant's own use of AI. Cut out, so the rest of the sentence still counts. */
const NOT_THE_APPLICANTS = new RegExp([
    // Choosing applicants, whoever does it: "AI will not be used to screen applicants", "read by a person, not by AI".
    `(?<!${APPLICANT_DOES}[^:;]{0,60}|\\b(?:for|detect\\w*|spot|flag) )${AI}(?![- ]${WRITTEN})(?:(?!${APPLICANT_DOES}|\\bbut\\b|\\b${WRITTEN}).){0,90}?${CHOOSING_APPLICANTS}`,
    `(?:${CHOOSE}(?:ed|d|ted|ied|ing|ion)?|\\b(?:rejected|assessment of (?:applicants?|candidates?)))\\b(?:(?!\\b(?:you|your|if|on|but|content|work|test|assessment|interview|exercise)\\b|\\b(?!completed)${WRITTEN}).){0,60}?\\b(?:by|using|with|through|without)\\b.{0,30}?${AI}`,
    // Running the hiring: "AI may be used in the selection process", but not "AI may not be used in...".
    `(?<!${APPLICANT_DOES}[^:;]{0,60})(?:${AI}(?: (?!(?:may|must|should|can)\\b|cannot)[\\w()-]+){0,3}? (?:(?:is|are|was|were|will|has|have)\\b(?: \\w+){0,2}? |(?:may|might|can|could)(?: (?!not\\b)\\w+){0,2}? )?(?:used?|assist\\w*|help\\w*|support\\w*|a factor)|\\b(?:will(?: not)?|won['’]t|is(?: not)?|may|might)(?: \\w+ly)? (?:us(?:e|ing)|utili[sz]\\w+)\\b.{0,40}?${AI})\\b(?:(?!\\bbut\\b|${RULE}).){0,60}?${HIRING}(?!.*${RULE})`,
    // A form's own question: "AI used in screening: Yes".
    `${AI}[^:]{0,40}${HIRING}[^:]{0,20}:\\s*(?:yes|no|none|n/a|not applicable)\\W*$`,
    // The employer, or what it hires with: "we do not use AI", "Example City uses AI", "the platform includes AI".
    `\\b(?:software|systems?|platforms?|website|portal|vendor|posting|tools?)\\b.{0,40}?\\b(?:us(?:e|es|ing)|includes?|contains?|involves?|incorporates?|features?|relies on|appl(?:y|ies))\\b(?:(?!${APPLICANT_DOES}|\\bdetect).){0,60}?${AI}(?! detect)`,
    `(?<!${APPLICANT_DOES}.{0,40}|\\bthat\\b.{0,40})\\b(?:(?:we|our (?:(?!applicant|candidate)\\w+ ){1,2}?|(?:the|this) (?:city|region|town|company|employer|university|organi[sz]ation|agency))\\b(?:(?!\\b(?:you|your|applicants?|candidates?|ask|require|expect|permit|allow|accept|reject|refuse)\\b).){0,60}?\\b(?:uses?|using|utili[sz]es?|rel(?:y|ies) on|builds?|makes?|develops?|creates?|sells?)|(?:does(?: not|n['’]t)(?: \\w+ly)? (?:use|utili[sz]e)|uses|utili[sz]es)|does (?:this|the|your) .{0,30}?use)\\b(?:(?!\\bdetect).){0,60}?${AI}(?! detect)`,
    String.raw`\bthe (?:successful|ideal|right) (?:candidate|applicant)\b|\b(?:build|develop|design)(?:ing)? (?:\w+ )?applications\b`,
    `\\bdecisions?\\b.{0,40}${AI}`,
    // Skills, products, jobs and law degrees.
    String.raw`\b(?:llb|jd|juris doctor|law)\b.{0,40}\bllm\b`,
    `\\b(?:responsible|ethical) ${AI}|${AI}(?: (?!to\\b)\\w+)? (?:experience|skills?|knowledge|expertise|background|exposure|proficiency|literacy|capabilit(?:y|ies)|training|products?|solutions?|platforms?|features?|compan(?:y|ies)|start-?ups?|teams?|labs?|research|strateg(?:y|ies)|polic(?:y|ies)|engineers?|developers?|specialists?|models?|vendors?)\\b`,
    `${AI}[- ](?:(?:powered|based|driven|enabled)(?! (?:tools?|assist|writing))|applications?\\b(?! (?:will|are|is|may|must)))`,
].join('|'), 'gi');

/** Duties and requirements, unless the sentence is about applying too or restricts something. */
const JOB_CONTENT = new RegExp([
    String.raw`^\W*(?:use(?! of)|apply|build|design|develop|create|review|write|draft|plan|lead|manage|support|train|test|teach|help|evaluate|assess|analy[sz]e|research|implement|deploy|integrate|maintain|monitor|advise|deliver|work (?:on|with|closely|alongside)|collaborate|identify|explore|promote|stay|conduct|ensure|provide|coordinate|optimi[sz]e)\b`,
    String.raw`\b(?:you(?:['’]| wi)ll|(?:candidate|incumbent|role|position|analyst|manager|coordinator|officer) (?:will|is responsible))\b`,
    String.raw`\b(?:experience|years|knowledge|familiar\w*|proficien\w*|understanding|expertise|asset|bonus|ability to|comfortable|passion\w*|curious|interest)\b`,
].join('|'), 'i');
/** A neighbouring sentence about doing the work oneself, not just where to send it or when. */
const OWN_WORK = /\b(?:own|yourself|alone|honest\w*|integrity|genuine\w*|cheat\w*|wr(?:ite|itten|iting)|tests?|assessment|exam\w*|exercise|answers?|responses?)\b/i;
/** Speaking to the reader and saying what not to do: "we want to hear from you, not ChatGPT". */
const TELLS_THEM_NOT_TO = new RegExp(`^(?=.*\\b(?:you|yours?|yourself|person|people)\\b).*(?:${NOT}|\\b(?:no|instead|rather|own)\\b)`, 'i');
/** "We use AI, but please don't use it to apply." */
const AI_AS_IT = /(?<=\b(?:us(?:e|ing)|employ|leave|leaving|rely(?:ing)? on|need|avoid|without|put|keep|let|ask) )(?:it|them|(?:these|those|such) tools)\b|\bdo(?:es|ing)? so\b|\b(?:it|they)\b(?= (?:(?:may|must|should|can)(?: not|n['’]t)|cannot)\b)/i;
/** "We don't use AI, and applicants should not either." */
const NOR_THEM = /\beither\b|\bthe same\b(?=.{0,20} (?:you|applicants?|candidates?)\b)/i;
const RESTRICTS = new RegExp(`${NOT}|\\b(?:no|only|own|instead|rather|unaided|unassisted|leave|skip|void|fail)\\b|\\b(?:disqualif|reject|remov|exclud|withdr|declin|discard|discourag|cheat|honest)`, 'i');

/** Fine to use, or asked about. */
const ALLOWS = new RegExp(`(?:\\b(?:tell us|describe|share|show|include|highlight|explain)\\b.{0,60}?\\b(?:how|time|when|examples?|projects?)\\b|\\b(?:may|can|welcome to|encouraged to|free to|allowed to|permitted to|happy for you to) (?:also )?use\\b.{0,80}?${AI}|${AI}.{0,60}?\\b(?:is|are) (?:\\w+ )?(?:allowed|permitted|fine|okay|ok|welcome|encouraged)\\b)`, 'i');
const TAKES_IT_BACK = new RegExp(`${NOT}|\\b(?:only|own|except|must|alone|yourself|itself)\\b`, 'i');

/** "Applicants should be aware that...": what follows is about the employer. */
const HEADS_UP = /\b(?:applicants?|candidates?|you|we)\b.{0,20}? (?:aware|advised?|note|informed?|notified|disclose|acknowledge) that\b|\bplease (?:be (?:advised|aware)|note) that\b|\btell you (?:that|whether|if)\b/i;
/** "AI Disclosure:" or the same on a line of its own, when what follows says who uses it. */
const AI_LABEL = new RegExp(`^(?:(?:notice|use|usage) of )?${AI}(?: (?:use|usage|hiring|recruitment))?(?: (?:notice|disclosure|statement|disclaimer|policy))?\\s*(?::|[-–—]\\s)\\s*(?=.*(?:${AI}|${CHOOSING}))`, 'i');

/** One per sentence, or per part where the subject changes: "we use AI to screen, but please don't use it to apply". */
const toParts = (text: string): string[] => text
    .replace(/\b([ei])\.([eg])\./gi, '$1$2').replace(/\betc\./gi, 'etc').replace(/\ba\.i\./gi, 'AI')
    .replace(/^(.{0,40}\b(?:notice|disclosure|statement|disclaimer))[ \t:]*\n+/gim, '$1: ')
    .replace(/([a-z,])[ \t]*\n[ \t]*(?=[a-z])/g, '$1 ')
    .replace(/([.!?;])[ \t]+(?=\S)|(,)? (?=(?:but(?! not)|however)\b)|(,) (?=(?:and |so |yet )?(?:we|you|applicants?|candidates?|please|do not|don['’]t)\b)/g, '$1$2$3\n')
    .split('\n').map(part => part.trim()).filter(Boolean);

const MAX_QUOTE = 200;

export const detectAiBan = (text: string): { isBanned: boolean; reason: string | null } => {
    const parts = toParts(text);
    for (const [index, part] of parts.entries()) {
        const [previous = '', next = ''] = [parts[index - 1], parts[index + 1]];
        const named = MENTIONS_AI.test(`${parts[index - 2] ?? ''}\n${previous}\n${part}`) && /\b(?:applicants?|candidates?|you|yours?|please)\b/i.test(part) ? part.replace(AI_AS_IT, 'AI').replace(NOR_THEM, 'no AI') : part;
        const rest = named.replace(HEADS_UP, '').replace(AI_LABEL, '').replace(NOT_THE_APPLICANTS, ' ');
        const isApplying = APPLYING.test(rest);
        const isAboutApplying = MENTIONS_AI.test(rest) && (isApplying || TELLS_THEM_NOT_TO.test(rest)
            || APPLYING.test(`${previous}\n${next}`) && (RESTRICTS.test(rest) || OWN_WORK.test(`${previous}\n${next}`)));
        const isJobContent = !isApplying && JOB_CONTENT.test(rest) && !RESTRICTS.test(rest);
        const isAllowed = ALLOWS.test(rest) && !TAKES_IT_BACK.test(`${rest}\n${next}`);
        const isBanned = BANS.test(rest) || (isAboutApplying && !isJobContent && !isAllowed);
        if (isBanned) return { isBanned: true, reason: part.length > MAX_QUOTE ? `${part.slice(0, MAX_QUOTE - 1)}…` : part };
    }
    return { isBanned: false, reason: null };
};

// Secondary check: employer name against the known-ban list.
// Call this after extraction once we have the company name.
export const checkKnownEmployerBan = (companyName: string): { isBanned: boolean; reason: string | null } => {
    if (!companyName) return { isBanned: false, reason: null };
    const normalized = companyName.toLowerCase();
    const match = KNOWN_AI_BAN_EMPLOYERS.find(e =>
        normalized.includes(e.name.toLowerCase()) ||
        e.aliases.some(a => normalized.includes(a.toLowerCase()))
    );
    return match
        ? { isBanned: true, reason: match.reason }
        : { isBanned: false, reason: null };
};

/**
 * Whether a job bans AI. A ban its analysis found always counts. Otherwise its posting is checked:
 * an older analysis only read the start of it.
 */
export const getAiBan = (job: Pick<SavedJob, 'analysis' | 'description' | 'company'>): { isBanned: boolean; reason: string | null } => {
    const { isAiBanned, aiBanReason } = job.analysis?.distilledJob ?? {};
    if (isAiBanned) return { isBanned: true, reason: aiBanReason || null };
    const textBan = detectAiBan(cleanJobText(job.description || ''));
    return textBan.isBanned ? textBan : checkKnownEmployerBan(job.company);
};

/** How much of a posting is sent to the AI. The whole posting is stored. */
export const MAX_AI_POSTING_LENGTH = 12000;

/** The whole posting, without page labels. For the AI, use `preCleanJobText`. */
export const cleanJobText = (text: string): string => {
    // Remove common website navigation/boilerplate labels that often get caught in clippings
    const junkPatterns = [
        /^ontario\.ca homepage/i,
        /^fran\u00e7ais/i,
        /^search job openings/i,
        /^menu$/i,
        /^\u2190 back to search/i,
        /^back to search results/i,
        /^home$/i,
        /^accessibility$/i,
        /^privacy$/i,
        /^terms of use$/i,
        /^contact us$/i,
        /^site map$/i,
        /^top$/i,
        /^skip to main content/i,
        /^skip to footer/i,
        /^view all jobs/i,
        /^search by/i,
        /^create alert/i,
        /^share this job/i,
        /\b(facebook|twitter|linkedin|email)\b/i,
        /^apply now/i,
        /^add to favorites/i,
        /^map pin/i,
        /^radius marker pin/i,
        /^job title or keywords/i,
        /^search$/i,
        /^flexible working locations/i,
        /\blogo\b/i,
        /^careers home/i,
        /^english$/i,
        /^sign in/i,
        /^create account/i,
        /^job search$/i,
        /^search results/i,
        /^previous job/i,
        /^next job/i,
        /^save this job/i,
        /^return to/i,
        /^back$/i,
        /^close$/i,
        /^navigation/i,
        /©|copyright/i,
        /^all rights reserved/i,
        /^powered by/i,
        /^cookies/i,
        /^skip to/i,
        /^go back/i,
        /^breadcrumb/i,
        /^footer/i,
        /^header/i,
        /^menu/i,
        /^toggle/i
    ];

    return text
        .split('\n')
        .filter(line => {
            const trimmed = line.trim();
            // Filter out empty lines, single character lines, and junk patterns
            if (trimmed.length < 3) return false;
            // Page labels are short. A longer line, a bullet or a sentence is part of the posting.
            const isLabel = trimmed.split(/\s+/).length <= 6 && !/^[-*•·]|[.:;@]/.test(trimmed);

            return !isLabel || !junkPatterns.some(pattern => pattern.test(trimmed));
        })
        .join('\n');
};

export const preCleanJobText = (text: string): string => cleanJobText(text).substring(0, MAX_AI_POSTING_LENGTH);

export const cleanCoverLetterOutput = (text: string): string => {
    let cleaned = text.trim();
    
    // 1. Remove markdown code blocks if present (any type)
    const codeBlockMatch = cleaned.match(/```(?:json|markdown|text)?\s*([\s\S]*?)\s*```/i);
    if (codeBlockMatch) {
        cleaned = codeBlockMatch[1];
    } else {
        // Fallback for dangling backticks
        cleaned = cleaned.replace(/^```[a-z]*\n/i, '').replace(/\n```$/m, '');
    }
    
    // 2. If it looks like JSON, try to parse and extract known keys
    if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
        try {
            const parsed = JSON.parse(cleaned);
            if (parsed.cover_letter) return parsed.cover_letter.trim();
            if (parsed.text) return parsed.text.trim();
            if (parsed.content) return parsed.content.trim();
        } catch (e) {
            // Not valid JSON, continue
        }
    }
    
    return cleaned.trim();
};

export type CoverLetterRecipient = Pick<DistilledJob, 'recipientName' | 'recipientTitle'>;

export const normalizeRecipientValue = (value: unknown): string =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : '';

const isLikelyRecipientName = (value: string): boolean => {
    const words = value.split(' ');
    if (words.length < 2 || words.length > 5) return false;
    if (/\b(?:hiring|selection|recruitment|search|talent|human resources|hr|committee|team|manager|management|department|office)\b/i.test(value)) {
        return false;
    }
    return /^[\p{L}][\p{L}'’.-]*(?:\s+[\p{L}][\p{L}'’.-]*){1,4}$/u.test(value);
};

const isLikelyRecipientTitle = (value: string): boolean =>
    /^(?:the\s+)?(?:hiring|selection|recruitment|search|talent|human resources|hr|department|committee|team|management|manager|director|supervisor|dean|faculty|office)\b/i.test(value);

const getCoverLetterGreeting = (recipient?: CoverLetterRecipient): string => {
    const name = normalizeRecipientValue(recipient?.recipientName);
    if (isLikelyRecipientName(name)) return `Dear ${name},`;

    const title = normalizeRecipientValue(recipient?.recipientTitle);
    if (isLikelyRecipientTitle(title)) return `Dear ${title},`;

    return 'Dear Hiring Manager,';
};

const CLOSING = /^\s*((?:with\s+)?(?:sincerely\s+yours|yours\s+(?:sincerely|truly|faithfully)|sincerely|respectfully\s+(?:yours|submitted)|respectfully|(?:(?:best|kind|kindest|warm|warmest)\s+)?regards|best\s+wishes)[,.!]?|(?:best|warmly|cheers|(?:many\s+)?thanks|thank\s+you),)(?:\s+(.+?))?\s*$/i;
const NAME_PLACEHOLDER = /^\[(?:your\s+)?(?:full\s+)?name\]$/i;
const LOOKS_LIKE_NAME = /^\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,4}$/u;
const POSTSCRIPT = /^\s*(?:p\.?\s?){1,2}s\b/i;

const isSameName = (line: string, name: string): boolean =>
    NAME_PLACEHOLDER.test(line.trim()) || line.trim().replace(/\s+/g, ' ').toLowerCase() === name.replace(/\s+/g, ' ').toLowerCase();

/** Lines that are only a closing, or a closing and a name. "Regards for safety..." is part of the letter. */
const findClosings = (lines: string[], isName: (text: string) => boolean) => lines.flatMap((line, index) => {
    const [, phrase, rest] = CLOSING.exec(line) ?? [];
    return phrase && (!rest || isName(rest)) ? [{ index, phrase, rest }] : [];
});

/** The last closing and everything after it, signed with `name` unless something else is written there. */
const splitSignOff = (lines: string[], name: string): { body: string[]; signOff: string } => {
    const nextLine = (index: number) => lines.findIndex((line, i) => i > index && line.trim());
    const isSignature = (text: string) => isSameName(text, name) || LOOKS_LIKE_NAME.test(text) || text.toLowerCase().startsWith(name.toLowerCase());
    const closings = findClosings(lines, isSignature).map(closing => {
        const next = closing.rest ? closing.index : nextLine(closing.index);
        return { ...closing, next, nameAt: next >= 0 && isSameName(closing.rest ?? lines[next], name) ? next : -1 };
    });
    // A P.S. can end with "regards," too, so one with the name wins.
    const closing = closings.filter(({ nameAt }) => nameAt >= 0).pop() ?? closings.pop();
    if (!closing) {
        // Sign above a P.S. This one needs its punctuation: "PS 118 was my school" is part of the letter.
        const postscript = lines.findIndex((line, i) => i > 0 && !lines[i - 1].trim() && /^\s*(?:p\.?\s?){1,2}s[.:]/i.test(line));
        const end = postscript < 0 ? lines.length : postscript;
        return { body: lines.slice(0, end), signOff: ['Sincerely,', name, ...(postscript < 0 ? [] : ['', ...lines.slice(end)])].join('\n') };
    }

    const { index, phrase, next, nameAt } = closing;
    const body = lines.slice(0, index);
    if (nameAt < 0 && next >= 0 && !POSTSCRIPT.test(lines[next])) return { body, signOff: lines.slice(index).join('\n').trim() };
    const after = nameAt >= 0 ? lines.slice(nameAt + 1) : next >= 0 ? ['', ...lines.slice(next)] : [];
    return { body, signOff: [phrase, name, ...after].join('\n').trimEnd() };
};

/**
 * For a letter the user may have edited: adds a greeting and sign-off where there are none, and
 * removes nothing they typed. Runs on every save and display, so a finished letter must not change.
 */
export const finalizeCoverLetterOutput = (
    text: string,
    candidateName?: string,
    recipient?: CoverLetterRecipient
): string => {
    const trimmed = text.trim();
    // Older letters can still be wrapped in the AI's JSON or code block.
    const isWrapped = /^(?:```[\s\S]*```|\{[\s\S]*\})$/.test(trimmed);
    const lines = (isWrapped ? cleanCoverLetterOutput(trimmed) : trimmed).split(/\r?\n/);
    const name = candidateName?.trim();
    const split = name ? splitSignOff(lines, name) : { body: lines, signOff: '' };
    const body = split.body.join('\n').trim();
    // Only the automatic sign-off is left, so the letter was cleared.
    if (!body && name && /^[^\n]+\n[^\n]+$/.test(split.signOff) && isSameName(split.signOff.split('\n')[1], name)) return '';

    const greeting = getCoverLetterGreeting(recipient);
    const normalizedBody = body && /^dear\s+hiring\s+manager,?\s*/i.test(body)
        ? `${greeting}\n\n${body.replace(/^dear\s+hiring\s+manager,?\s*/i, '').trim()}`
        : body && /^(dear\b|to whom it may concern\b|to\s+(?:the\s+)?(?:hiring|selection|recruitment|search|management|committee|team)\b)/i.test(body)
            ? body
            : body
                ? `${greeting}\n\n${body}`
                : body;
    return [normalizedBody, split.signOff].filter(Boolean).join('\n\n');
};

/** For a letter straight from the AI: whatever it signed with becomes the account name. A P.S. stays. */
export const finalizeGeneratedCoverLetter = (
    text: string,
    candidateName?: string,
    recipient?: CoverLetterRecipient
): string => {
    const lines = cleanCoverLetterOutput(text).replace(/\s*\[(?:your\s+)?name\]\s*$/i, '').split(/\r?\n/);
    const name = candidateName?.trim();
    const closing = findClosings(lines, rest => NAME_PLACEHOLDER.test(rest) || LOOKS_LIKE_NAME.test(rest)).pop();
    const postscript = closing ? lines.findIndex((line, index) => index > closing.index && POSTSCRIPT.test(line)) : -1;
    const letter = closing ? [
        ...lines.slice(0, closing.index),
        ...(name ? ['', 'Sincerely,', name] : []),
        ...(postscript >= 0 ? ['', ...lines.slice(postscript)] : []),
    ] : lines;
    return finalizeCoverLetterOutput(letter.join('\n'), name, recipient);
};
