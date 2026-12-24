import React, { useMemo } from 'react';
import type { SavedJob, ResumeProfile, JobAnalysis, TargetJob } from '../../types';
import type { UserTier } from '../../types/app';
import { useCoverLetterEditor } from './hooks/useCoverLetterEditor';
import { useUser } from '../../contexts/UserContext';
import { useNextGen } from '../../hooks/useNextGen';
import { RdFeedbackService } from '../../services/ai/rd/feedbackService';
import { Sparkles, PenTool, ShieldAlert } from 'lucide-react';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { GenerationProgress } from './components/cover-letter/GenerationProgress';
import { CoverLetterPreview } from './components/cover-letter/CoverLetterPreview';
import { getAiBan, hasResumeEvidence } from '../../services/ai/jobContext';
import { printElement } from '../../utils/printService';

// Sub-components
import { CoverLetterHeader } from './components/cover-letter/CoverLetterHeader';
import { CoverLetterComparisonView } from './components/cover-letter/CoverLetterComparisonView';
import { CoverLetterContextSection } from './components/cover-letter/CoverLetterContextSection';
import { CoverLetterEmptyState } from './components/cover-letter/CoverLetterEmptyState';

interface CoverLetterEditorProps {
    job: SavedJob;
    analysis: JobAnalysis;
    bestResume: ResumeProfile | undefined;
    userTier: UserTier;
    targetJobs: TargetJob[];
    onJobUpdate: (job: SavedJob) => void;
}

export const CoverLetterEditor: React.FC<CoverLetterEditorProps> = (props) => {
    const { bestResume, analysis, job } = props;
    const { user, fullName } = useUser();
    const isNextGen = useNextGen();
    const {
        generating,
        showContextInput,
        setShowContextInput,
        copiedState,
        comparisonVersions,
        localJob,
        handleCopy,
        handleUpdateContext,
        handleGenerateCoverLetter,
        handleSelectVariant,
        handleRejectVariants,
        shownLetter,
        handleTypeCoverLetter,
        handleEditCoverLetter,
        saveTyped,
        generationStatus,
        generationProgress,
        isGenerating,
        acknowledgedAiBan,
        setAcknowledgedAiBan,
        hardEligibilityRequirements,
        acknowledgedHardEligibility,
        setAcknowledgedHardEligibility,
    } = useCoverLetterEditor(props);

    const { isBanned: isAiBanned, reason: aiBanReason } = useMemo(() => getAiBan(job), [job]);

    // The choice between a reference draft and writing it yourself.
    const isChoosing = isAiBanned && !acknowledgedAiBan && !shownLetter && !isGenerating && !comparisonVersions;
    const handleGenerateRequest = () => {
        if (isAiBanned && acknowledgedAiBan && !localJob.coverLetter) setAcknowledgedAiBan(false);
        else void handleGenerateCoverLetter();
    };

    if (!bestResume || (!shownLetter && !hasResumeEvidence([bestResume]))) {
        return <CoverLetterEmptyState />;
    }

    const handleDownload = () => {
        printElement('cover-letter-print-target', `Cover Letter - ${job.analysis?.distilledJob.roleTitle || job.position}`);
        if (isNextGen && user && localJob.coverLetter) {
            void RdFeedbackService.captureArtifactUsage(user.id, {
                jobId: localJob.id,
                roleModelId: analysis.distilledJob?.canonicalTitle,
                promptVersion: localJob.promptVersion,
                styleCategory: localJob.coverLetterStyle,
                styleLabel: localJob.coverLetterStyleLabel,
                content: localJob.coverLetter,
                action: 'download',
                sensitiveValues: [fullName, localJob.company, analysis.distilledJob?.canonicalTitle],
            });
        }
    };

    return (
        <div className="space-y-6">
            {/* Main Editor Container */}
            <div className="bg-white dark:bg-neutral-900 rounded-3xl shadow-sm border border-neutral-200 dark:border-neutral-800 overflow-hidden">
                <CoverLetterHeader
                    coverLetter={localJob.coverLetter}
                    userTier={props.userTier}
                    generating={generating}
                    isChoosing={isChoosing}
                    copiedState={copiedState}
                    handleCopy={handleCopy}
                    handleGenerateCoverLetter={handleGenerateRequest}
                    setShowContextInput={setShowContextInput}
                    onDownload={handleDownload}
                />

                {/* Safety Warning */}
                {isAiBanned && (
                    <div className="px-8 py-6 border-b border-neutral-100 dark:border-neutral-800/50 bg-neutral-50/30 dark:bg-neutral-900/30">
                        <Alert
                            variant="warning"
                            title="Employer AI Prohibition Detected"
                            message="This job posting explicitly discourages or bans the use of AI/LLMs. Use this draft ONLY as a reference."
                        />
                    </div>
                )}

                {hardEligibilityRequirements.length > 0 && (
                    <div className="px-8 py-6 border-b border-neutral-100 dark:border-neutral-800/50 bg-neutral-50/30 dark:bg-neutral-900/30">
                        <Alert
                            variant="warning"
                            title="Eligibility requirement in this posting"
                            message={(
                                <div className="space-y-3">
                                    <p>
                                        This job posting says applicants must meet the requirement{hardEligibilityRequirements.length === 1 ? '' : 's'} below. Navigator cannot verify this from your resume or profile.
                                    </p>
                                    <ul className="list-disc space-y-1 pl-5 text-sm font-medium">
                                        {hardEligibilityRequirements.map((requirement) => (
                                            <li key={requirement}>{requirement}</li>
                                        ))}
                                    </ul>
                                    {!acknowledgedHardEligibility ? (
                                        <div className="space-y-2 pt-1">
                                            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                                                Confirm that you meet these requirements before generating or refining this letter.
                                            </p>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                onClick={() => setAcknowledgedHardEligibility(true)}
                                                className="border-amber-500/40 text-amber-800 hover:bg-amber-50 dark:text-amber-200 dark:hover:bg-amber-950/30"
                                            >
                                                I confirm I meet these requirements
                                            </Button>
                                        </div>
                                    ) : (
                                        <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                                            Confirmed for this application. You are responsible for verifying the posting&apos;s requirements before applying.
                                        </p>
                                    )}
                                </div>
                            )}
                        />
                    </div>
                )}

                {/* Editor Area */}
                <div className="p-6 min-h-[600px] flex flex-col bg-white dark:bg-neutral-900">
                    {isGenerating ? (
                        <GenerationProgress 
                            status={generationStatus || "Drafting Narrative"} 
                            progress={generationProgress} 
                            title="Architecting Your Story"
                        />
                    ) : comparisonVersions ? (
                        <CoverLetterComparisonView
                            versions={comparisonVersions}
                            handleSelectVariant={handleSelectVariant}
                            handleRejectVariants={handleRejectVariants}
                        />
                    ) : shownLetter || (isAiBanned && acknowledgedAiBan) ? (
                        <div
                            className="flex-1 text-neutral-800 dark:text-neutral-200 leading-relaxed text-sm whitespace-pre-wrap selection:bg-neutral-100 dark:selection:bg-neutral-500/30 outline-none transition-colors border-none p-2 min-h-[500px]"
                            contentEditable
                            suppressContentEditableWarning
                            onInput={(e) => handleTypeCoverLetter(e.currentTarget.innerText)}
                            onBlur={(e) => handleEditCoverLetter(e.currentTarget.innerText)}
                            role="textbox"
                            aria-label="Cover Letter Content"
                            spellCheck={false}
                        >
                            {shownLetter || ''}
                        </div>
                    ) : isChoosing ? (
                        <div className="flex-1 flex flex-col items-center justify-center text-center space-y-6 py-20 animate-in fade-in duration-700">
                            <div className="w-24 h-24 bg-amber-50 dark:bg-amber-950/40 rounded-full flex items-center justify-center">
                                <ShieldAlert className="w-10 h-10 text-amber-500" />
                            </div>
                            <div className="max-w-md space-y-3">
                                <h3 className="text-xl font-black text-neutral-900 dark:text-white tracking-tight">AI-Assisted Applications Prohibited</h3>
                                <p className="text-neutral-500 dark:text-neutral-400 text-sm leading-relaxed">
                                    {aiBanReason || 'This employer prohibits the use of AI to write application materials.'}
                                </p>
                                <p className="text-neutral-400 dark:text-neutral-500 text-xs leading-relaxed">
                                    You can still generate a draft for personal reference — to understand the format or get ideas — but <strong>do not submit it directly</strong>.
                                </p>
                            </div>
                            <div className="flex flex-col sm:flex-row gap-3">
                                <Button
                                    variant="accent"
                                    size="lg"
                                    onClick={() => handleGenerateCoverLetter()}
                                    className="px-8 bg-amber-500 hover:bg-amber-600 border-amber-500 hover:border-amber-600"
                                    icon={<Sparkles className="w-4 h-4" />}
                                >
                                    Generate for reference only
                                </Button>
                                <Button
                                    variant="outline"
                                    size="lg"
                                    onClick={() => setAcknowledgedAiBan(true)}
                                    className="px-8"
                                    icon={<PenTool className="w-4 h-4" />}
                                >
                                    I'll write it myself
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex-1 flex flex-col items-center justify-center text-center space-y-8 py-20 animate-in fade-in duration-700">
                            <div className="w-24 h-24 bg-neutral-50 dark:bg-neutral-800 rounded-full flex items-center justify-center">
                                <PenTool className="w-10 h-10 text-neutral-300" />
                            </div>
                            <div className="max-w-md">
                                <h3 className="text-xl font-black text-neutral-900 dark:text-white mb-3 tracking-tight">Ready to Draft</h3>
                                <p className="text-neutral-500 dark:text-neutral-400 font-bold text-sm leading-relaxed mb-8">
                                    Create a personalized, story-driven cover letter tailored specifically to this role and company.
                                </p>
                                <Button
                                    variant="accent"
                                    size="lg"
                                    onClick={() => handleGenerateCoverLetter()}
                                    className="px-8"
                                    icon={<Sparkles className="w-4 h-4" />}
                                >
                                    Generate Story
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Hidden component for printing */}
            <div className="hidden">
                 {localJob.coverLetter && (
                    <CoverLetterPreview 
                        id="cover-letter-print-target"
                        content={localJob.coverLetter}
                        date={new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                        roleTitle={job.analysis?.distilledJob.roleTitle || job.position}
                        recipientName={job.analysis?.distilledJob.recipientName || undefined}
                        recipientTitle={job.analysis?.distilledJob.recipientTitle || undefined}
                        companyName={job.analysis?.distilledJob.companyName || job.company}
                        userProfile={{
                            name: fullName || user?.user_metadata?.full_name || '',
                            email: bestResume.contact?.email || user?.email || '',
                            phone: bestResume.contact?.phone,
                        }}
                    />
                )}
            </div>

            {/* Personal Context Section */}
            {showContextInput && !isChoosing && (
                <CoverLetterContextSection
                    contextNotes={localJob.contextNotes}
                    generating={generating}
                    handleUpdateContext={handleUpdateContext}
                    onBlur={saveTyped}
                    handleGenerateCoverLetter={handleGenerateRequest}
                    setShowContextInput={setShowContextInput}
                    hasCoverLetter={!!localJob.coverLetter}
                />
            )}
        </div>
    );
};
