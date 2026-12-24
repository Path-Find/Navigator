import { STORAGE_KEYS } from '../../constants';
import { LocalStorage } from '../../utils/localStorage';
import { leaveWithoutAsking } from './unsavedEdits';

/** Whose data this browser holds. Kept after signing out, for anything that isn't cleared then. */
const OWNER = 'jobfit_data_owner';
/** Set while signing out, so the data still goes if the page closes before that finishes. */
const SIGNING_OUT = 'jobfit_signing_out';

/** What was entered in onboarding before signing in. Kept in this tab, for whoever signs in next. */
const PENDING_PROFILE = 'pending_user_meta';

export const savePendingProfile = (profile: { applicationName: string; journey: string; intent: string }) => {
    try {
        sessionStorage.setItem(PENDING_PROFILE, JSON.stringify(profile));
    } catch {
        // Ignore (e.g. storage turned off)
    }
};
export const clearPendingProfile = () => {
    try {
        sessionStorage.removeItem(PENDING_PROFILE);
    } catch {
        // Ignore
    }
};
export const getPendingName = (): string | null => {
    try {
        const { applicationName } = JSON.parse(sessionStorage.getItem(PENDING_PROFILE) || '{}');
        return typeof applicationName === 'string' ? applicationName.trim() || null : null;
    } catch {
        return null;
    }
};

/** Who this tab has been working for: it holds their data in memory too. */
let tabOwner: string | null = null;
let reloading = false;

/**
 * Clears this browser's copy only. This runs on every sign-out, which must never delete anything
 * from the database. Reload afterwards: open pages still hold the old data and encryption key.
 */
export const clearBrowserData = () => {
    [
        STORAGE_KEYS.RESUMES,
        STORAGE_KEYS.JOBS_HISTORY,
        STORAGE_KEYS.DELETED_JOBS,
        STORAGE_KEYS.SKILLS,
        STORAGE_KEYS.ROLE_MODELS,
        STORAGE_KEYS.TARGET_JOBS,
        STORAGE_KEYS.TRANSCRIPT_CACHE,
        'NAVIGATOR_PROGRAM_REQUIREMENTS',
        'NAVIGATOR_TARGET_CREDITS',
        'jobfit_vault_seed',
        'navigator_test_user',
        'navigator_user_tier',
    ].forEach(key => LocalStorage.remove(key));
    clearPendingProfile();
};

/** Only once everything is saved: from here on, reopening the app clears this browser's copy. */
export const startSigningOut = () => LocalStorage.set(SIGNING_OUT, 'true');
export const cancelSigningOut = () => LocalStorage.remove(SIGNING_OUT);

/** Runs before the app starts. Also catches anything written while the page was closing. */
export const finishSigningOut = () => {
    if (!LocalStorage.get(SIGNING_OUT)) return;
    clearBrowserData();
    LocalStorage.remove(SIGNING_OUT);
};

const startOver = () => {
    clearPendingProfile();
    reloading = true;
    leaveWithoutAsking();
    window.location.reload();
};

/**
 * Call with whoever is signed in before using this browser's data for them. If it belongs to
 * someone else, clears it, reloads and returns true: nothing may be read or saved after that.
 */
export const isSomeoneElses = (userId: string): boolean => {
    if (reloading) return true;
    const owner = LocalStorage.get(OWNER);
    const otherOwner = owner !== null && owner !== userId;
    if (otherOwner) {
        window.localStorage.clear();
        // At once, so other tabs still open for the last person can't store anything from here on.
        LocalStorage.set(OWNER, userId);
    }
    if (otherOwner || (tabOwner && tabOwner !== userId)) {
        // Again on the way back in, in case something was still being written.
        if (otherOwner) startSigningOut();
        startOver();
        return true;
    }
    tabOwner = userId;
    if (!owner) LocalStorage.set(OWNER, userId);
    return false;
};

/**
 * Whether someone else signed in from another tab, so this browser's data is theirs now. Reloads
 * this tab if so. Check right before storing anything, without waiting for anything in between.
 */
export const isTakenOver = (): boolean => {
    const owner = LocalStorage.get(OWNER);
    if (!tabOwner || !owner || owner === tabOwner) return false;
    if (!reloading) startOver();
    return true;
};
