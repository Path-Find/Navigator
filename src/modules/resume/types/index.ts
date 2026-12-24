export type EducationCredentialType =
    | 'High school'
    | 'Certificate'
    | 'Diploma'
    | 'Associate degree'
    | "Bachelor's degree"
    | "Master's degree"
    | 'Doctorate'
    | 'Professional degree'
    | 'Other';

export interface ExperienceBlock {
    id: string;
    type: 'summary' | 'work' | 'education' | 'project' | 'skill' | 'volunteer' | 'other';
    title: string;       // Job Title, Degree, or Project Name
    organization: string; // Company, School, or Organization
    credentialType?: EducationCredentialType;
    dateRange: string;   // e.g. "Jan 2023 - Present"
    bullets: string[];   // The specific points
    isVisible: boolean;  // toggle to include/exclude in analysis
    narrativeContext?: string; // Story behind the bullets, captured via resume interview
    // Exact dates for application forms (YYYY-MM or YYYY-MM-DD). Set through the MCP; the app never shows or edits them.
    start?: string;
    end?: string;
    startApproximate?: boolean;
    endApproximate?: boolean;
}

export interface ResumeSuggestion {
    id: string;
    type: 'add' | 'update' | 'remove';
    suggestion: string;
    impact: string;
    source: string;
    dateAdded: number;
}

export type CandidateStorySource = 'resume_interview' | 'general_interview' | 'profile_interview';

export interface EntryLink { type: 'entry'; id: string }
/** A transcript course. The term includes its year: "Fall 2024". */
export interface CourseLink { type: 'course'; code: string; term: string }

export interface CandidateStory {
    id: string;
    text: string;
    tags: string[];
    source: CandidateStorySource;
    question?: string;
    approvedAt: number;
    // Set through the MCP; the app only keeps them. Older stories have none.
    result?: string; // What came of it, with any real number the user gave
    skills?: string[]; // Skills it proves, by canonical name
    from?: EntryLink | CourseLink; // Where it happened. What it points to may have been deleted since
}

export interface CandidateProfileSignal {
    id: string;
    key: 'career_stage' | 'career_direction' | 'education_status' | 'preferred_emphasis' | 'boundary';
    value: string;
    source: 'profile_interview' | 'user_setting';
    approvedAt: number;
}

export type CandidateProfileFactSource = 'resume' | 'education_record' | 'profile_interview' | 'user_setting' | 'imported_profile';
export type CandidateProfileFactCategory = 'direction' | 'availability' | 'experience' | 'skill' | 'preference' | 'story' | 'education';
export type CandidateProfileFactStatus = 'confirmed' | 'dismissed' | 'stale';

/** A source-labelled fact that can be reviewed before it becomes prompt context. */
export interface CandidateProfileFact {
    id: string;
    category: CandidateProfileFactCategory;
    value: string;
    tags: string[];
    source: CandidateProfileFactSource;
    sourceLabel: string;
    sourceVersion: string;
    status: CandidateProfileFactStatus;
    updatedAt: number;
}

export type CandidateEducationCourseStatus = 'completed' | 'upcoming' | 'withdrawn';

/** Compact course context. It intentionally does not store a raw transcript. */
export interface CandidateEducationCourse {
    id: string;
    code: string;
    title: string;
    term: string;
    status: CandidateEducationCourseStatus;
    source: 'education_record' | 'transcript';
    sourceVersion: string;
    grade?: string;
}

export interface CandidateEducationContext {
    university: string;
    program?: string;
    courses: CandidateEducationCourse[];
    source: 'education_record' | 'transcript';
    sourceVersion: string;
    capturedAt: number;
}

export type CandidateRelocationPreference = 'not_open' | 'within_region' | 'within_country' | 'open_to_relocation' | 'depends';
export type CandidateWorkArrangement = 'on_site' | 'hybrid' | 'remote' | 'no_preference';
export type CandidateEmploymentType = 'full_time' | 'part_time' | 'contract' | 'internship' | 'co_op' | 'seasonal';
export type CandidateStartTiming = 'immediately' | 'within_one_month' | 'specific_date' | 'flexible';

/** Structured availability preferences. City is the only short user-entered field. */
export interface CandidateAvailability {
    city?: string;
    relocation: CandidateRelocationPreference;
    workArrangements: CandidateWorkArrangement[];
    employmentTypes: CandidateEmploymentType[];
    startTiming: CandidateStartTiming;
    startDate?: string;
    updatedAt: number;
}

export type CandidateProfileInsightKey = 'possible_first_role' | 'current_education';
export type CandidateProfileInsightStatus = 'confirmed' | 'dismissed';

export interface CandidateProfileInsightSuggestion {
    key: CandidateProfileInsightKey;
    value: string;
    reason: string;
    source: 'resume';
    sourceVersion: string;
}

export interface CandidateProfileInsight extends CandidateProfileInsightSuggestion {
    id: string;
    status: CandidateProfileInsightStatus;
    updatedAt: number;
}

export interface CandidateProfileContext {
    signals: CandidateProfileSignal[];
    stories: CandidateStory[];
    facts?: CandidateProfileFact[];
    education?: CandidateEducationContext;
    availability?: CandidateAvailability;
    currentBlockIds?: string[];
    insights?: CandidateProfileInsight[];
    completedAt?: number;
}

/** Printed at the top of the resume. The name comes from the account. */
export interface ResumeContact {
    email?: string; // The account's email is used when this is empty
    phone?: string;
    website?: string;
}

/** A standard answer for application forms. Sensitive: never put one in an AI prompt. */
export interface FormAnswer {
    id: string;
    question: string;
    answer: string;
    note?: string; // When it applies, for example one employer only
}

export interface ResumeProfile {
    id: string;
    name: string;
    contact?: ResumeContact; // Set through the MCP; the app only reads it
    formAnswers?: FormAnswer[]; // Added through the MCP; the app can edit and delete them
    blocks: ExperienceBlock[];
    suggestedUpdates?: ResumeSuggestion[]; // New: Persistent bank of AI suggestions
    candidateProfile?: CandidateProfileContext; // Approved reusable context from profile/general interviews
    updatedAt?: number;
    importRevision?: number; // Incremented on each PDF import to trigger UI sync
}

export interface RoleModelProfile {
    id: string;
    name: string;
    headline: string;
    organization: string;
    topSkills: string[];
    careerSnapshot: string;
    experience: ExperienceBlock[];
    rawTextSummary: string;
    dateAdded: number;
}

export interface ResumeRow {
    id: string;
    user_id: string;
    profile_id: string;
    content: ResumeProfile;
    name?: string;
    created_at?: string;
    updated_at?: string;
}
