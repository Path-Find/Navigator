import { Storage } from '../../../services/storageService';
import { withTimeout } from '../../../utils/promiseUtils';
import type { Transcript } from '../../../types';

/**
 * The saved transcript, or null if it can't be loaded in time: scores, letters and interviews go
 * ahead without courses rather than not at all. Waits a little longer than the read itself, which
 * falls back to this browser's copy when it runs out of time.
 */
export const loadTranscriptForScoring = async (): Promise<Transcript | null> => {
    try {
        return await withTimeout(Storage.getTranscript(), 15_000);
    } catch (err) {
        console.error('Failed to load transcript for scoring:', err);
        return null;
    }
};
