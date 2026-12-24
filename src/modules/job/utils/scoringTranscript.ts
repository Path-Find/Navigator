import { Storage } from '../../../services/storageService';
import { withTimeout } from '../../../utils/promiseUtils';
import type { Transcript } from '../../../types';

/**
 * The saved transcript, or null if there is none. Throws if it can't be loaded, so a job is never
 * scored as if there were no courses. Waits a little longer than the read itself, which falls back
 * to this browser's copy when it runs out of time.
 */
export const loadTranscriptForScoring = (): Promise<Transcript | null> => withTimeout(Storage.getTranscript(), 15_000);
