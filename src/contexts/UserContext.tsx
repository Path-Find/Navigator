import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { authClient, getAccessToken } from '../lib/auth-client';
import { Storage } from '../services/storageService';
import { cancelSigningOut, clearBrowserData, clearPendingProfile, getPendingName, isSomeoneElses, startSigningOut } from '../services/storage/browserData';
import { leaveWithoutAsking } from '../services/storage/unsavedEdits';
import { getDeviceFingerprint } from '../utils/fingerprint';
import { STORAGE_KEYS } from '../constants';
import { LocalStorage } from '../utils/localStorage';
import { invalidateUserIdCache } from '../services/storage/storageCore';
import { useUserPreferences, type UserPreferencesContextType } from './UserPreferencesContext';
import { useToast } from './ToastContext';
import { ERROR_MESSAGES, notSignedOut } from '../utils/errorMessages';
import { withTimeout } from '../utils/promiseUtils';

import type { UserTier } from '../types';

interface ProfileRow {
    subscription_tier: string | null;
    is_admin: boolean | null;
    is_tester: boolean | null;
    next_gen_enabled: boolean | null;
    journey: string | null;
    device_id: string | null;
    last_archetype_update: number | null;
    accepted_tos_version: number | null;
    full_name: string | null;
    cover_letter_preferences: string | null;
}

const getTestUser = (): User | null => {
    if (typeof window !== 'undefined' && LocalStorage.get('navigator_test_user')) {
        return { id: 'test-user', email: 'test@example.com' } as unknown as User;
    }
    return null;
};

// api/profile.ts replaces direct supabase.from('profiles') calls — Neon has no
// client-safe direct-Postgres access, so profile reads/writes go through this instead.
async function fetchProfile(): Promise<ProfileRow | null> {
    const token = await getAccessToken();
    if (!token) return null;
    const res = await fetch('/api/profile', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const { profile } = await res.json();
    return profile;
}

async function patchProfile(updates: Record<string, unknown>): Promise<void> {
    const token = await getAccessToken();
    if (!token) throw new Error('Not authenticated');
    const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
    });
    if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: 'Profile update failed' }));
        throw new Error(error);
    }
}

interface UserCoreContextType {
    user: User | null;
    userTier: UserTier;
    actualTier: UserTier;
    isTester: boolean;
    isAdmin: boolean;
    isNextGenEnabled: boolean;
    fullName: string | null;
    coverLetterPreferences: string | null;
    isLoading: boolean;
    isEmailVerified: boolean;
    signOut: () => Promise<void>;
    setSimulatedTier: (tier: UserTier | null) => void;
    simulatedTier: UserTier | null;
    updateProfile: (updates: Partial<{ first_name: string; last_name: string; full_name: string; device_id: string; journey: string; last_archetype_update: number; accepted_tos_version: number; next_gen_enabled: boolean; cover_letter_preferences: string | null }>) => Promise<void>;
    refreshUser: () => Promise<void>;
    resendVerificationEmail: () => Promise<{ success: boolean; error?: unknown }>;
}

// Combined type exposed to consumers — keeps useUser() API unchanged
export type UserContextType = UserCoreContextType & UserPreferencesContextType;

const UserContext = createContext<UserCoreContextType | undefined>(undefined);

export const UserProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const prefs = useUserPreferences();
    const { showError } = useToast();

    const [user, setUser] = useState<User | null>(null);
    const [actualTier, setActualTier] = useState<UserTier>('free');
    const [simulatedTier, setSimulatedTier] = useState<UserTier | null>(null);
    const [isTester, setIsTester] = useState(false);
    const [isAdmin, setIsAdmin] = useState(false);
    const [isNextGenEnabled, setIsNextGenEnabled] = useState(false);
    const [fullName, setFullName] = useState<string | null>(null);
    const [coverLetterPreferences, setCoverLetterPreferences] = useState<string | null>(null);
    const [isEmailVerified, setIsEmailVerified] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    const isSigningOut = useRef(false);

    const userTier = simulatedTier ?? actualTier;

    const processUser = async (currentUser: User | null) => {
        if (currentUser && currentUser.id !== getTestUser()?.id && isSomeoneElses(currentUser.id)) return;
        setUser(currentUser);
        setIsEmailVerified(!!currentUser?.email_confirmed_at);

        if (!currentUser) {
            setActualTier('free');
            setIsTester(false);
            setIsAdmin(false);
            setIsNextGenEnabled(false);
            setSimulatedTier(null);
            setFullName(null);
            setCoverLetterPreferences(null);
            setIsLoading(false);
            return;
        }

        // Start non-blocking fingerprinting immediately
        (getDeviceFingerprint() as Promise<string>).then(fingerprint => {
            if (currentUser) {
                fetchProfile().then(profile => {
                    if (profile && profile.device_id !== fingerprint) {
                        patchProfile({ device_id: fingerprint }).catch((err: unknown) => console.warn("Fingerprint update failed:", err));
                    }
                }).catch(() => console.warn("Fingerprint profile fetch failed"));
            }
        }).catch((err: unknown) => console.warn("Device fingerprint failed:", err));

        // Read here too: when this runs twice at once, the other run may save and clear it first.
        const pendingName = getPendingName();
        try {
            const profileData = await fetchProfile();

            if (profileData) {
                const tier = (profileData.subscription_tier as UserTier) || 'free';
                setActualTier(profileData.is_admin ? 'admin' : tier);
                setIsAdmin(profileData.is_admin || false);
                setIsTester(profileData.is_tester || false);
                // Admins always have access to NextGen; the profile flag remains
                // available for non-admin rollout/testing until it is retired.
                setIsNextGenEnabled(profileData.is_admin || profileData.next_gen_enabled || false);
                const { full_name, displayName } = currentUser.user_metadata ?? {};
                const metadataName = [full_name, displayName].find(name => typeof name === 'string' && name.trim())?.trim();
                const resolvedFullName = profileData.full_name || metadataName || pendingName || getPendingName();
                setFullName(resolvedFullName);
                if (profileData.full_name) clearPendingProfile();
                else if (resolvedFullName) {
                    patchProfile({ full_name: resolvedFullName }).then(clearPendingProfile).catch((err: unknown) => {
                        console.warn('Initial application name sync failed:', err);
                    });
                }
                setCoverLetterPreferences(profileData.cover_letter_preferences || null);

                // If they have an account, they've implicitly accepted privacy/terms
                LocalStorage.set(STORAGE_KEYS.PRIVACY_ACCEPTED, 'true');

                prefs.applyFromProfile(profileData);
            }
        } catch (err) {
            console.error('Error fetching user profile:', err);
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        // Initial Session Check
        authClient.getSession().then(({ data: { session } }) => {
            const testUser = getTestUser();
            const targetUser = session?.user ?? testUser;

            if (!targetUser) {
                setIsLoading(false);
                return;
            }

            processUser(targetUser);

            if (!session?.user && testUser) {
                setActualTier((LocalStorage.get('navigator_user_tier') as UserTier) || 'free');
            }
        }).catch(() => {
            setIsLoading(false);
            processUser(null);
        });

        // Auth Change Listener
        const { data: { subscription } } = authClient.onAuthStateChange((_event, session) => {
            invalidateUserIdCache();
            processUser(session?.user ?? getTestUser());
        });

        return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const signOut = async () => {
        if (isSigningOut.current) return;
        isSigningOut.current = true;
        try {
            const unsaved = getTestUser() ? null : await Storage.sendUnsaved();
            // Edits that are only on screen would be gone after signing in again, so those always stay.
            if (unsaved && (unsaved.signedIn || unsaved.onlyOnScreen)) {
                showError(unsaved.signedIn ? notSignedOut(unsaved) : ERROR_MESSAGES.SESSION_UNCONFIRMED);
                return;
            }
            // With changes left and no session to save them with, this tells an ended session from a lost connection.
            if (!unsaved) startSigningOut();
            const error = await withTimeout(authClient.signOut({ scope: 'local' })).then(result => result.error, (err: Error) => err);
            if (error && !error.message?.includes('Auth session missing')) {
                console.error('Sign out failed:', error);
                cancelSigningOut();
                showError(unsaved ? notSignedOut(unsaved) : ERROR_MESSAGES.SIGN_OUT_FAILED);
                return;
            }
            if (unsaved) {
                invalidateUserIdCache();
                processUser(null);
                // Leaving the page clears messages, so this waits until the home page is up.
                setTimeout(() => showError(ERROR_MESSAGES.SESSION_ENDED_UNSAVED), 500);
                return;
            }
            clearBrowserData();
            leaveWithoutAsking();
            window.location.href = '/';
        } finally {
            isSigningOut.current = false;
        }
    };

    const updateProfile = async (updates: Partial<{ first_name: string; last_name: string; full_name: string; device_id: string; journey: string; last_archetype_update: number; accepted_tos_version: number; next_gen_enabled: boolean; cover_letter_preferences: string | null }>) => {
        if (!user) {
            if (updates.journey) prefs.setJourney(updates.journey);
            if (updates.last_archetype_update) prefs.setLastArchetypeUpdate(updates.last_archetype_update);
            if (updates.accepted_tos_version) prefs.setAcceptedTosVersion(updates.accepted_tos_version);
            return;
        }

        // Store current state for rollback
        const oldJourney = prefs.journey;
        const oldLastArchetypeUpdate = prefs.lastArchetypeUpdate;
        const oldAcceptedTosVersion = prefs.acceptedTosVersion;
        const oldNextGenEnabled = isNextGenEnabled;
        const oldFullName = fullName;
        const oldCoverLetterPreferences = coverLetterPreferences;

        // Optimistically update local state
        if (updates.full_name !== undefined) setFullName(updates.full_name);
        if (updates.journey) {
            prefs.setJourney(updates.journey);
            // Auto-update archetype timestamp when journey changes
            prefs.setLastArchetypeUpdate(Date.now());
        }
        if (updates.last_archetype_update) prefs.setLastArchetypeUpdate(updates.last_archetype_update);
        if (updates.accepted_tos_version) prefs.setAcceptedTosVersion(updates.accepted_tos_version);
        if (updates.next_gen_enabled !== undefined) setIsNextGenEnabled(updates.next_gen_enabled);
        if (updates.cover_letter_preferences !== undefined) {
            setCoverLetterPreferences(updates.cover_letter_preferences);
        }

        try {
            await patchProfile(updates);
        } catch (error) {
            console.error("Failed to update profile context. Rolling back.", error);

            // Rollback
            prefs.setJourney(oldJourney);
            prefs.setLastArchetypeUpdate(oldLastArchetypeUpdate);
            prefs.setAcceptedTosVersion(oldAcceptedTosVersion);
            setIsNextGenEnabled(oldNextGenEnabled);
            setFullName(oldFullName);
            setCoverLetterPreferences(oldCoverLetterPreferences);

            throw error;
        }
    };

    const resendVerificationEmail = async () => {
        if (!user?.email) return { success: false, error: 'No email found' };
        const { error } = await authClient.resend({
            type: 'signup',
            email: user.email,
        });
        return { success: !error, error };
    };

    const refreshUser = async () => {
        const { data: { user: updatedUser } } = await authClient.getUser();
        if (updatedUser) {
            processUser(updatedUser);
        }
    };

    return (
        <UserContext.Provider value={{
            user,
            userTier,
            actualTier,
            isTester,
            isAdmin,
            isNextGenEnabled,
            fullName,
            coverLetterPreferences,
            isLoading,
            isEmailVerified,
            signOut,
            simulatedTier,
            setSimulatedTier,
            updateProfile,
            refreshUser,
            resendVerificationEmail,
        }}>
            {children}
        </UserContext.Provider>
    );
};

export const useUser = (): UserContextType => {
    const context = useContext(UserContext);
    if (context === undefined) {
        throw new Error('useUser must be used within a UserProvider');
    }
    const prefs = useUserPreferences();
    return { ...context, ...prefs };
};
