let currentInterviewId: string | null = null;

/** Call when an interview starts. Later calls in it share this ID, so it counts once toward the monthly limit. */
export const beginInterview = (): void => { currentInterviewId = crypto.randomUUID(); };

export const getInterviewId = (): string => {
    if (!currentInterviewId) beginInterview();
    return currentInterviewId!;
};
