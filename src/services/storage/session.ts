import { getUserId, invalidateUserIdCache } from './storageCore';
import { withTimeout } from '../../utils/promiseUtils';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

/**
 * Throws when there is no session, or it could not be read: a save must not look done then.
 * Saves wait for each other, so nothing here may wait forever.
 */
export const requireUserId = async (): Promise<string> => {
    let userId = await withTimeout(getUserId());
    if (!userId) {
        // A missing ID is remembered for a few seconds, which would also fail a retry right after signing in.
        invalidateUserIdCache();
        userId = await withTimeout(getUserId());
    }
    if (!userId) throw new Error(ERROR_MESSAGES.SESSION_UNCONFIRMED);
    return userId;
};
