import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { CustomSkill } from '../../../types';
import { TRACKING_EVENTS } from '../../../constants';
import { Storage } from '../../../services/storageService';
import { EventService } from '../../../services/eventService';
import { ERROR_MESSAGES, saveErrorMessage } from '../../../utils/errorMessages';
import { withSkill } from '../skillUtils';
import { useToast } from '../../../contexts/ToastContext';
import { useUser } from '../../../contexts/UserContext';

interface SkillContextType {
    skills: CustomSkill[];
    interviewSkill: string | null;
    isLoading: boolean;
    /** False until `skills` is the list of whoever is signed in. True after a failed load too, since skills are optional. */
    hasSettled: boolean;

    // Actions
    setInterviewSkill: (skill: string | null) => void;
    /** Keeps the skill's level. Resolves to false when the skill could not be saved; the error is already shown. */
    handleInterviewComplete: (evidence: string, skillNameOverride?: string) => Promise<boolean>;
    /** Changes the list on screen, once the change is saved. */
    updateSkills: (change: (current: CustomSkill[]) => CustomSkill[]) => void;
}

const SkillContext = createContext<SkillContextType | undefined>(undefined);

export const useSkillContext = () => {
    const context = useContext(SkillContext);
    if (!context) {
        throw new Error('useSkillContext must be used within a SkillProvider');
    }
    return context;
};

export const SkillProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [skills, setSkills] = useState<CustomSkill[]>([]);
    const [interviewSkill, setInterviewSkill] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const { showError } = useToast();
    const { user } = useUser();

    /** Counts changes to the list, so a read that began before one can't undo it. */
    const changesRef = useRef(0);

    const updateSkills = useCallback((change: (current: CustomSkill[]) => CustomSkill[]) => {
        changesRef.current += 1;
        setSkills(change);
    }, []);

    // Loads again whenever someone else is signed in
    const userId = user?.id;
    // Whose skills these are: right after the account changes, they are still the last one's.
    const [settledFor, setSettledFor] = useState<string>();
    useEffect(() => {
        if (!userId) return;
        let isCurrent = true;
        const load = async () => {
            let changes: number;
            let loaded: CustomSkill[];
            do {
                changes = changesRef.current;
                loaded = await Storage.getSkills(true);
            } while (isCurrent && changes !== changesRef.current);
            if (isCurrent) setSkills(loaded);
        };
        load()
            .catch(err => {
                console.error("Failed to load skills:", err);
                if (isCurrent) showError(ERROR_MESSAGES.SKILLS_NOT_LOADED);
            })
            .finally(() => {
                if (!isCurrent) return;
                setIsLoading(false);
                setSettledFor(userId);
            });
        return () => {
            isCurrent = false;
            setSkills([]);
            setIsLoading(true);
            setSettledFor(undefined);
        };
    }, [userId, showError]);

    const handleInterviewComplete = useCallback(async (evidence: string, skillNameOverride?: string) => {
        const skillToUpdate = skillNameOverride || interviewSkill;

        if (!skillToUpdate) return false;

        try {
            const updatedSkill = await Storage.saveSkill({ name: skillToUpdate, evidence });
            EventService.trackUsage(TRACKING_EVENTS.SKILLS);
            updateSkills(current => withSkill(current, updatedSkill));

            if (!skillNameOverride) {
                setInterviewSkill(null);
            }
            return true;
        } catch (err) {
            console.error("Failed to save skill:", err);
            showError(saveErrorMessage(err, "Failed to save skill. Please try again."));
            return false;
        }
    }, [interviewSkill, showError, updateSkills]);

    return (
        <SkillContext.Provider value={{
            skills,
            interviewSkill,
            isLoading,
            hasSettled: settledFor === userId,
            setInterviewSkill,
            handleInterviewComplete,
            updateSkills
        }}>
            {children}
        </SkillContext.Provider>
    );
};
