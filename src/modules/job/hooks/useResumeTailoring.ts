import { getUserFriendlyError } from '../../../utils/errorMessages';
import { useState, useCallback } from 'react';
import { formatParsedJobContext, tailorExperienceBlock } from '../../../services/geminiService';
import { Storage } from '../../../services/storageService';
import { RESUME_TAILORING } from '../../../constants';
import type { SavedJob } from '../types';
import type { ExperienceBlock } from '../../resume/types';
import { useNextGen } from '../../../hooks/useNextGen';
import { RdFeedbackService } from '../../../services/ai/rd/feedbackService';
import { RdEmbeddingService } from '../../../services/ai/rd/embeddingService';
import { useUser } from '../../../contexts/UserContext';

const withTailored = (bullets: Record<string, string[]>) => (current: SavedJob): Partial<SavedJob> => ({
    tailoredResumes: { ...current.tailoredResumes, ...bullets },
    tailorCounts: {
        ...current.tailorCounts,
        ...Object.fromEntries(Object.keys(bullets).map(id => [id, (current.tailorCounts?.[id] || 0) + 1])),
    },
});

export const useResumeTailoring = (
    job: SavedJob,
    onUpdateJob: (job: SavedJob) => void,
    showError: (msg: string) => void,
    showSuccess: (msg: string) => void
) => {
    const [tailoringBlockId, setTailoringBlockId] = useState<string | null>(null);
    const [bulkTailoringProgress, setBulkTailoringProgress] = useState<{ current: number; total: number } | null>(null);
    const isNextGen = useNextGen();
    const { user } = useUser();

    const handleHyperTailor = useCallback(async (block: ExperienceBlock) => {
        const analysis = job.analysis;
        if (!analysis || tailoringBlockId) return;

        const currentCount = job.tailorCounts?.[block.id] || 0;
        if (currentCount >= RESUME_TAILORING.MAX_TAILORS_PER_BLOCK) {
            showError(`Limit reached (${RESUME_TAILORING.MAX_TAILORS_PER_BLOCK}/${RESUME_TAILORING.MAX_TAILORS_PER_BLOCK}). Save this job or use another block.`);
            return;
        }

        setTailoringBlockId(block.id);
        try {
            const textToUse = formatParsedJobContext(
                analysis.distilledJob,
                analysis.selectedAcademicEvidence || []
            );
            const instructions = analysis.resumeTailoringInstructions || analysis.tailoringInstructions || [];
            const tailoredBullets = await tailorExperienceBlock(block, textToUse, instructions, job.id);

            onUpdateJob(await Storage.patchJob(job, withTailored({ [block.id]: tailoredBullets })));

            if (isNextGen && user) {
                RdFeedbackService.captureSignal(user.id, {
                    roleModelId: analysis.distilledJob?.canonicalTitle,
                    signalType: 'explicit_approval',
                    context: 'tailoring',
                    outputContent: block.bullets,
                    userCorrection: tailoredBullets,
                    metadata: { blockId: block.id, job_id: job.id }
                }, [job.company, analysis.distilledJob?.canonicalTitle, block.organization]);

                // Phase 2: Professional Latent Space
                // Silently vectorize this tailored block to build the user's trajectory map
                RdEmbeddingService.vectorizeAndStore(
                    user.id,
                    tailoredBullets.join('\n'),
                    'experience_block',
                    block.id
                );
            }
        } catch (err) {
            showError("Tailoring failed: " + getUserFriendlyError(err));
        } finally {
            setTailoringBlockId(null);
        }
    }, [job, tailoringBlockId, onUpdateJob, showError, isNextGen, user]);

    const handleBulkTailor = useCallback(async (blocks: ExperienceBlock[]) => {
        const analysis = job.analysis;
        if (!analysis || tailoringBlockId || bulkTailoringProgress) return;

        const untailored = blocks.filter(b => {
            const counts = job.tailorCounts?.[b.id] || 0;
            return !job.tailoredResumes?.[b.id] && counts < RESUME_TAILORING.MAX_TAILORS_PER_BLOCK;
        });

        if (untailored.length === 0) {
            showSuccess("No eligible blocks to tailor (already tailored or limit reached).");
            return;
        }

        setBulkTailoringProgress({ current: 0, total: untailored.length });
        const tailored: Record<string, string[]> = {};

        try {
            for (let i = 0; i < untailored.length; i++) {
                const block = untailored[i];
                setBulkTailoringProgress({ current: i + 1, total: untailored.length });
                setTailoringBlockId(block.id);

                const textToUse = formatParsedJobContext(
                    analysis.distilledJob,
                    analysis.selectedAcademicEvidence || []
                );
                const instructions = analysis.resumeTailoringInstructions || analysis.tailoringInstructions || [];
                tailored[block.id] = await tailorExperienceBlock(block, textToUse, instructions, job.id);
            }
        } catch (err) {
            showError("Bulk tailoring stopped: " + getUserFriendlyError(err));
        }

        // Keep whatever finished, even if a later block failed.
        try {
            if (Object.keys(tailored).length > 0) onUpdateJob(await Storage.patchJob(job, withTailored(tailored)));
        } catch (err) {
            showError("Failed to save tailored bullets: " + getUserFriendlyError(err));
        } finally {
            setTailoringBlockId(null);
            setBulkTailoringProgress(null);
        }
    }, [job, tailoringBlockId, bulkTailoringProgress, onUpdateJob, showError, showSuccess]);

    const handleResetBlock = useCallback(async (blockId: string) => {
        if (!job.tailoredResumes?.[blockId]) return;

        try {
            onUpdateJob(await Storage.patchJob(job, current => {
                const remaining = { ...current.tailoredResumes };
                delete remaining[blockId];
                return { tailoredResumes: Object.keys(remaining).length > 0 ? remaining : undefined };
            }));
        } catch (err) {
            showError("Failed to reset: " + getUserFriendlyError(err));
        }
    }, [job, onUpdateJob, showError]);

    return {
        tailoringBlockId,
        bulkTailoringProgress,
        handleHyperTailor,
        handleBulkTailor,
        handleResetBlock
    };
};
