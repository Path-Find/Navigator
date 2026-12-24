import type { CoverLetterStyleCategory } from '../../../prompts/coverLetter';
import type { CourseLink, EntryLink } from '../../resume/types';

export type JobRequirementCategory = 'skill' | 'education' | 'coursework' | 'experience' | 'hard_gate' | 'other';
export type JobRequirementPriority = 'required' | 'preferred' | 'hard_gate';

export interface JobRequirement {
    text: string;
    category: JobRequirementCategory;
    priority: JobRequirementPriority;
}

export interface DistilledJob {
    companyName: string;
    roleTitle: string;
    /** A clearly named person the application should address, when the posting states one. */
    recipientName?: string | null;
    /** A clearly stated addressee title or hiring group, when the posting states one. */
    recipientTitle?: string | null;
    location?: string | null;
    applicationDeadline: string | null;
    keySkills: string[];
    requiredSkills?: { name: string; level: 'learning' | 'comfortable' | 'expert' }[];
    coreResponsibilities: string[];
    salaryRange?: string | null;
    coverLetterHooks?: string[]; // Employer/role-specific details worth referencing in a letter.
    source?: string | null;
    category?: 'technical' | 'general' | 'managerial' | 'trades' | 'healthcare' | 'creative'; // AI-determined category
    canonicalTitle?: string; // New: Standardized title for farming
    isAiBanned?: boolean; // New: Safety flag
    aiBanReason?: string; // New: Context for the ban
    referenceCode?: string | null; // New: Capture job ID/reference number
    requirements?: JobRequirement[]; // Structured source of truth; legacy arrays below remain for compatibility.
    educationRequirements?: string[];
    courseworkRequirements?: string[];
    experienceRequirements?: string[];
    hardGates?: string[];
    preferredRequirements?: string[];
}

export interface CoverLetterCritique {
    decision: 'Reject' | 'Weak' | 'Average' | 'Strong' | 'Exceptional';
    feedback: string[];
    strengths: string[];
    hallucinationAlerts?: string[];
}

export interface CoverLetterVariant {
    text: string;
    promptVersion: string;
    styleCategory: CoverLetterStyleCategory;
    styleLabel: string;
    styleDescription: string;
}

/** A requirement the user's evidence doesn't show, and the form answer that settled it, if one has. */
export interface JobQuestion {
    requirement: string;
    question: string;
    answerId?: string;
}

/** Something the user really has. A skill goes by its saved name. */
export type ProofLink = EntryLink | CourseLink | { type: 'story'; id: string } | { type: 'skill'; name: string };

/** What answers one requirement of the posting, best first. Only 'none' has no proof. */
export interface RequirementMatch {
    requirement: string;
    strength: 'strong' | 'partial' | 'none';
    proof: ProofLink[]; // May have been deleted since
}

export interface JobAnalysis {
    analysisVersion?: number;
    reaction?: { verdict: 'like' | 'pass'; reason?: string; at: number }; // What the user thought of the job, and why
    interest?: { level: 'high' | 'medium' | 'low'; reason: string }; // Whether they would want it; separate from the match score
    awaitingClaude?: boolean; // Saved through the MCP server and not scored yet; the app must not score it itself
    compatibilityScore?: number;
    bestResumeProfileId?: string;
    reasoning?: string;
    strengths?: string[];
    weaknesses?: string[];
    distilledJob: DistilledJob;
    cleanedDescription?: string; // New: Persist the cleaned description for reuse
    // OLD: Single generic list
    tailoringInstructions?: string[]; // Kept for backwards compatibility with old analyses
    // NEW: Separate lists for resume vs cover letter
    resumeTailoringInstructions?: string[];
    coverLetterTailoringInstructions?: string[];
    recommendedBlockIds?: string[]; // New: AI tells us exactly which blocks to keep
    tailored?: { summary?: string; bullets?: Record<string, string[]>; counts?: Record<string, number> }; // Only in the database copy; see tailoredText.ts
    contextNotes?: string; // Also only in the database copy
    internalAnalysis?: string; // New: Private scratchpad for AI "thinking" & logic checks
    selectedAcademicEvidence?: string[]; // Relevant transcript facts selected for downstream writing
    questions?: JobQuestion[]; // Set through the MCP. Missing on jobs scored without it; answers stay in formAnswers
    matches?: RequirementMatch[]; // Set through the MCP. Missing on jobs scored without them
}

export interface SavedJob {
    id: string; // The unique Submission ID for this specific user action
    roleId?: string; // The canonical ID for the role (e.g. 'software-engineer')
    company: string;
    position: string;
    description: string;
    url?: string;
    location?: string;
    dateAdded: number;
    updatedAt?: number;

    // Legacy / Full Analysis
    analysis?: JobAnalysis;

    // Analysis & Content
    fitScore?: number;
    fitAnalysis?: string;
    resumeId: string; // The resume used for this application

    // Application Assets
    contextNotes?: string;
    coverLetter?: string;
    coverLetterCritique?: string | CoverLetterCritique;

    // Hyper-Tailored Resume
    // Key = Block ID, Value = Rewritten Bullets
    tailoredResumes?: Record<string, string[]>;
    tailoredSummary?: string;
    tailorCounts?: Record<string, number>; // Tracks how many times each block has been tailored

    // Optimization / A/B Testing
    initialCoverLetter?: string; // The raw AI output before user edits
    promptVersion?: string;      // ID of the prompt variant used
    coverLetterStyle?: CoverLetterStyleCategory; // Stable category for the selected cover-letter style
    coverLetterStyleLabel?: string; // Human-readable label for the selected style
    editScore?: number;          // Levenshtein distance (lower = better)

    // Analysis Progress (Ephemeral-ish)
    progress?: number; // 0-100
    progressMessage?: string; // e.g. "Extracting details..."

    // Outcome Tracking
    status?: 'saved' | 'applied' | 'interview' | 'offer' | 'rejected' | 'ghosted' | 'analyzing' | 'error' | 'feed';
}

export interface JobFeedItem {
    id: string;
    title: string;
    company: string;
    location: string;
    url: string;
    postedDate: string; // ISO string
    matchScore?: number;
    source: 'scraped' | 'other' | 'email';
    sourceType?: 'scraper' | 'email';
    triageReasoning?: string;
    isNew?: boolean;
}

export interface InterviewQuestion {
    id: string;
    question: string;
    rationale?: string;
    category: 'technical' | 'behavioral' | 'situational'; // Re-added
    answerFramework?: 'STAR' | 'ARC';
    tips?: string;
    followUp?: InterviewQuestion;
    isFollowUp?: boolean; // New: Flag to identify inserted follow-up questions
}

export interface InterviewResponseAnalysis {
    decision: 'Reject' | 'Weak' | 'Average' | 'Strong' | 'Exceptional';
    feedback: string;
    strengths: string[];
    improvements: string[];
    betterVersion: string;
    resumeSuggestions?: {
        type: 'add' | 'update' | 'remove';
        suggestion: string;
        impact: string;
    }[];
}
