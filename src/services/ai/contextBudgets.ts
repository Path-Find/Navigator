export const AI_CONTEXT_BUDGETS = {
    resumeBlocks: 8,
    broadResumeBlocks: 50,
    resumeBullets: 5,
    narrativeCharacters: 1200,
    transcriptCourses: 40,
    courseExtractionCourses: 60,
    profileFacts: 8,
    profileStories: 3,
    educationCourses: 5,
    verifiedSkills: 8,
} as const;

/** Words too common in postings to show that a skill is relevant. */
export const GENERIC_SKILL_WORDS = new Set(['management', 'operations', 'skills', 'planning', 'general', 'service', 'services', 'based', 'team', 'text']);
