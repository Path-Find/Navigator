import { useState, useEffect, useCallback } from 'react';
import type { AppState, RoleModelProfile, TargetJob, Transcript, GapAnalysisResult } from '../../../types';
import { Storage } from '../../../services/storageService';
import { parseRoleModel, analyzeGap, analyzeRoleModelGap, generateRoadmap } from '../../../services/geminiService';
import { loadTranscriptForScoring } from '../../job/utils/scoringTranscript';
import { ScraperService } from '../../../services/scraperService';
import { ERROR_MESSAGES, saveErrorMessage } from '../../../utils/errorMessages';
import { useToast } from '../../../contexts/ToastContext';
import { checkRoleModelLimit } from '../../../services/usageLimits';
import { authClient } from '../../../lib/auth-client';

export const useCoachManager = () => {
    const { showInfo, showError } = useToast();

    const [roleModels, setRoleModels] = useState<RoleModelProfile[]>([]);
    const [targetJobs, setTargetJobs] = useState<TargetJob[]>([]);
    const [transcript, setTranscript] = useState<Transcript | null>(null);
    const [activeAnalysisIds, setActiveAnalysisIds] = useState<Set<string>>(new Set());
    const [isLoading, setIsLoading] = useState(true);

    // Initial Load
    useEffect(() => {
        let mounted = true;
        setIsLoading(true);
        (async () => {
            // Each on its own, so the others still show without it.
            const messages = new Set<string>();
            const loaded = async <T,>(load: Promise<T>, otherwise: T, message: string): Promise<T> => {
                try {
                    return await load;
                } catch (err) {
                    console.error("Failed to load coach data:", err);
                    if (mounted && !messages.has(message)) showError(message);
                    messages.add(message);
                    return otherwise;
                }
            };
            const [loadedRoleModels, loadedTargetJobs, loadedTranscript] = await Promise.all([
                loaded(Storage.getRoleModels(true), [], ERROR_MESSAGES.COACH_NOT_LOADED),
                loaded(Storage.getTargetJobs(true), [], ERROR_MESSAGES.COACH_NOT_LOADED),
                loaded(Storage.getTranscript(true), null, ERROR_MESSAGES.TRANSCRIPT_NOT_LOADED),
            ]);
            if (mounted) {
                setRoleModels(loadedRoleModels);
                setTargetJobs(loadedTargetJobs);
                setTranscript(loadedTranscript);
                setIsLoading(false);
            }
        })();
        return () => { mounted = false; };
    }, [showError]);

    const handleAddRoleModel = useCallback(async (file: File) => {
        try {
            const { data: { user } } = await authClient.getUser();
            if (user) {
                const limitResult = await checkRoleModelLimit(user.id);
                if (!limitResult.allowed) {
                    const msg = limitResult.reason === 'free_limit_reached'
                        ? 'Upgrade to add role models.'
                        : `Role model limit reached (${limitResult.used}/${limitResult.limit}). Remove one or upgrade your plan.`;
                    throw new Error(msg);
                }
            }

            await new Promise<void>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = async () => {
                    try {
                        const result = reader.result as string;
                        if (!result || !result.includes(',')) {
                            throw new Error('Failed to read file: unexpected format');
                        }
                        const base64 = result.split(',')[1];
                        const parsed = await parseRoleModel(base64, file.type);
                        const updated = await Storage.addRoleModel(parsed);
                        setRoleModels(updated);
                        resolve();
                    } catch (err) { reject(err); }
                };
                reader.onerror = () => reject(new Error("Failed to read file"));
                reader.readAsDataURL(file);
            });
        } catch (err) {
            console.error("Failed to add role model:", err);
            throw err;
        }
    }, []);

    const handleDeleteRoleModel = useCallback(async (id: string) => {
        try {
            const updated = await Storage.deleteRoleModel(id);
            setRoleModels(updated);
        } catch (err) {
            console.error("Failed to delete role model:", err);
            showError(saveErrorMessage(err, "Failed to delete role model. Please try again."));
        }
    }, [showError]);

    const handleRunGapAnalysis = useCallback(async (targetJobId: string, { resumes, skills }: { resumes: AppState['resumes'], skills: AppState['skills'] }) => {
        const targetJob = targetJobs.find(tj => tj.id === targetJobId);
        if (!targetJob) return;

        setActiveAnalysisIds(prev => new Set(prev).add(targetJobId));
        if (showInfo) showInfo("AI Coach is analyzing your skill gap in the background...");

        try {
            // Empty can also mean it didn't load, so this tries once more, then goes ahead without.
            const currentSkills = skills.length > 0 ? skills : await Storage.getSkills(true).catch(() => skills);
            const analysisPromise = (targetJob.type === 'role_model' && targetJob.roleModelId)
                ? (() => {
                    const rm = roleModels.find(r => r.id === targetJob.roleModelId);
                    return rm
                        ? analyzeRoleModelGap(rm, resumes, currentSkills)
                        : Promise.reject(new Error("Role Model not found"));
                })()
                : analyzeGap(roleModels, resumes, currentSkills, transcript ?? await loadTranscriptForScoring());

            const analysis: GapAnalysisResult = await analysisPromise;

            const updatedList = await Storage.patchTargetJob(targetJob, () => ({ gapAnalysis: analysis }));
            setTargetJobs(updatedList);
        } catch (err) {
            console.error("Gap Analysis Failed", err);
            showError(saveErrorMessage(err, 'Gap analysis failed. Please try again.'));
        } finally {
            setActiveAnalysisIds(prev => {
                const next = new Set(prev);
                next.delete(targetJobId);
                return next;
            });
        }
    }, [targetJobs, roleModels, transcript, showInfo, showError]);

    const handleGenerateRoadmap = useCallback(async (targetJobId: string) => {
        const targetJob = targetJobs.find(tj => tj.id === targetJobId);
        if (!targetJob || !targetJob.gapAnalysis) return;

        setActiveAnalysisIds(prev => new Set(prev).add(`${targetJobId}-roadmap`));
        if (showInfo) showInfo("AI Coach is building your 12-month roadmap...");

        try {
            const roadmap = await generateRoadmap(targetJob.gapAnalysis);
            const updatedList = await Storage.patchTargetJob(targetJob, () => ({ roadmap }));
            setTargetJobs(updatedList);
        } catch (err) {
            console.error("Roadmap Generation Failed", err);
            showError(saveErrorMessage(err, 'Roadmap generation failed. Please try again.'));
        } finally {
            setActiveAnalysisIds(prev => {
                const next = new Set(prev);
                next.delete(`${targetJobId}-roadmap`);
                return next;
            });
        }
    }, [targetJobs, showInfo, showError]);

    const handleToggleMilestone = useCallback(async (targetJobId: string, milestoneId: string) => {
        const targetJob = targetJobs.find(tj => tj.id === targetJobId);
        if (!targetJob || !targetJob.roadmap) return;

        try {
            const updatedList = await Storage.patchTargetJob(targetJob, current => ({
                roadmap: current.roadmap?.map(m =>
                    m.id === milestoneId ? { ...m, status: m.status === 'completed' ? 'pending' as const : 'completed' as const } : m
                ),
            }));
            setTargetJobs(updatedList);
        } catch (err) {
            console.error("Failed to save milestone:", err);
            showError(saveErrorMessage(err, "Failed to save milestone. Please try again."));
        }
    }, [targetJobs, showError]);

    const handleTargetJobCreated = useCallback(async (url: string) => {
        try {
            let jobDescription = url;
            if (url.startsWith('http')) {
                jobDescription = await ScraperService.scrapeJobContent(url);
            }

            // Derive a title from the content: use the first non-empty line (up to 60 chars),
            // or fall back to the URL hostname, or a generic placeholder.
            const firstLine = jobDescription.split('\n').find(l => l.trim().length > 3)?.trim() ?? '';
            const fallback = url.startsWith('http')
                ? new URL(url).hostname.replace(/^www\./, '')
                : 'New Dream Job';
            const baseTitle = firstLine.slice(0, 60) || fallback;
            const existingTitles = new Set(targetJobs.map(j => j.title));
            let title = baseTitle;
            let counter = 2;
            while (existingTitles.has(title)) {
                title = `${baseTitle} (${counter++})`;
            }

            const newGoal: TargetJob = {
                id: crypto.randomUUID(),
                title,
                description: jobDescription,
                dateAdded: Date.now(),
            };

            const updated = await Storage.saveTargetJob(newGoal);
            setTargetJobs(updated);
        } catch (err) {
            console.error("Failed to add target job:", err);
            throw err;
        }
    }, [targetJobs]);

    const handleEmulateRoleModel = useCallback(async (roleModelId: string) => {
        const roleModel = roleModels.find(rm => rm.id === roleModelId);
        if (!roleModel) return;

        const newTarget: TargetJob = {
            id: crypto.randomUUID(),
            title: `Emulate: ${roleModel.name}`,
            description: roleModel.rawTextSummary || roleModel.careerSnapshot,
            dateAdded: Date.now(),
            type: 'role_model',
            roleModelId: roleModel.id
        };

        try {
            const updated = await Storage.saveTargetJob(newTarget);
            setTargetJobs(updated);
        } catch (err) {
            console.error("Failed to create emulation target:", err);
            showError(saveErrorMessage(err, "Failed to create target. Please try again."));
        }
    }, [roleModels, showError]);

    const handleUpdateTargetJob = useCallback(async (targetJob: TargetJob) => {
        try {
            const updatedList = await Storage.patchTargetJob(targetJob, () => targetJob);
            setTargetJobs(updatedList);
        } catch (err) {
            console.error("Failed to update target job:", err);
            showError(saveErrorMessage(err, "Failed to save changes. Please try again."));
        }
    }, [showError]);

    return {
        roleModels,
        targetJobs,
        transcript,
        activeAnalysisIds,
        isLoading,
        handleAddRoleModel,
        handleDeleteRoleModel,
        handleRunGapAnalysis,
        handleGenerateRoadmap,
        handleToggleMilestone,
        handleTargetJobCreated,
        handleEmulateRoleModel,
        handleUpdateTargetJob,
        setTranscript
    };
};
