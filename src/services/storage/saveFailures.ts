/** Lets the screen say when a job couldn't be saved. Saving runs in the background, so nothing waits for it. */
let listener: ((message: string) => void) | null = null;

/** What was said since something last saved, so one outage is mentioned once. */
let told: string | null = null;
/** Jobs already mentioned. One the database keeps refusing isn't mentioned again on every edit. */
const mentioned = new Map<string, string>();

export const onJobSaveFailed = (show: (message: string) => void) => {
    listener = show;
    return () => { if (listener === show) listener = null; };
};

export const jobSaveFailed = (jobId: string, message: string) => {
    if (told === message || mentioned.get(jobId) === message || !listener) return;
    told = message;
    mentioned.set(jobId, message);
    listener(message);
};

export const jobSaved = (jobId: string) => {
    told = null;
    mentioned.delete(jobId);
};
