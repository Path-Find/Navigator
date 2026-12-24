import type { ResumeProfile } from '../../resume/types';

type BankSuggestionType = 'add' | 'update' | 'remove';

export const computeSnippets = (resumes: ResumeProfile[]) => {
    if (!resumes || resumes.length === 0) return [];

    const primaryResume = resumes[0];
    const experienceBlocks =
        primaryResume.blocks?.filter(
            (b) => b.isVisible && (b.type === 'work' || b.type === 'volunteer' || b.type === 'project')
        ) || [];

    if (experienceBlocks.length === 0) return [];

    const indices = new Set<number>();
    while (indices.size < Math.min(2, experienceBlocks.length)) {
        indices.add(Math.floor(Math.random() * experienceBlocks.length));
    }

    return Array.from(indices).map((index) => {
        const block = experienceBlocks[index];
        return {
            text: block.organization || block.title,
            source: block.title !== block.organization ? block.title : block.dateRange
        };
    });
};

/** Resolves to false when the suggestion could not be saved. */
export const handleBankSuggestion = async (
    suggestion: { type: BankSuggestionType; suggestion: string; impact: string },
    resumes: ResumeProfile[],
    handleUpdateResume: (resume: ResumeProfile) => Promise<boolean>
): Promise<boolean> => {
    if (resumes.length === 0) return false;

    const primaryResume = resumes[0];
    // Still listed after a failed save, so send it again instead of adding it twice.
    if (primaryResume.suggestedUpdates?.some(item => item.suggestion === suggestion.suggestion)) return handleUpdateResume(primaryResume);
    const newSuggestion = {
        id: crypto.randomUUID(),
        type: suggestion.type,
        suggestion: suggestion.suggestion,
        impact: suggestion.impact,
        source: 'Interview Advisor',
        dateAdded: Date.now()
    };

    const updatedResume: ResumeProfile = {
        ...primaryResume,
        suggestedUpdates: [
            ...(primaryResume.suggestedUpdates || []),
            newSuggestion
        ]
    };

    return handleUpdateResume(updatedResume);
};
