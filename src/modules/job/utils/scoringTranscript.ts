import { Storage } from '../../../services/storageService';
import { withTimeout } from '../../../utils/promiseUtils';
import type { Transcript } from '../../../types';

/** The saved transcript, or null if it can't be loaded in time: a job is scored without courses rather than not at all. */
export const loadTranscriptForScoring = async (): Promise<Transcript | null> => {
    try {
        return await withTimeout(Storage.getTranscript());
    } catch (err) {
        console.error('Failed to load transcript for scoring:', err);
        return null;
    }
};
