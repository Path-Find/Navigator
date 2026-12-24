import { isCurrentEntry, withCurrentEnd } from '../utils/currentEntry';
import { useState, useCallback, useEffect, useRef } from 'react';
import type { ExperienceBlock, ResumeProfile, ResumeSuggestion } from '../types';
import { EventService } from '../../../services/eventService';
import { TRACKING_EVENTS } from '../../../constants';
import { watchEdits } from '../../../services/storage/unsavedEdits';

type SectionType = ExperienceBlock['type'];

export function useResumeEditor(
    initialResume: ResumeProfile | null,
    resumes: ResumeProfile[],
    onSave: (resumes: ResumeProfile[]) => Promise<boolean>
) {
    const [movingBlockId, setMovingBlockId] = useState<string | null>(null);
    const onSaveRef = useRef(onSave);
    useEffect(() => { onSaveRef.current = onSave; });

    // Always-fresh ref so the debounce effect doesn't capture a stale initialResume
    const initialResumeRef = useRef(initialResume);
    useEffect(() => { initialResumeRef.current = initialResume; });

    // Sync blocks when the active resume changes (new profile ID) OR after a PDF import
    // (same ID but bumped importRevision). Keeps the editor in sync with external writes
    // without triggering on every normal save (which would cause a perpetual-save loop).
    const syncKey = `${resumes[0]?.id}:${resumes[0]?.importRevision ?? 0}`;
    // `loaded` and `blocks` only ever change together here, and only an edit changes `blocks`
    // alone. So when a render fails and React drops this update, nothing looks edited.
    const [editor, setEditor] = useState(() => {
        const loaded = initialResume?.blocks || [];
        return { syncKey: undefined as string | undefined, loaded, blocks: loaded };
    });
    if (resumes.length > 0 && syncKey !== editor.syncKey) {
        const loaded = resumes[0].blocks || [];
        setEditor({ syncKey, loaded, blocks: loaded });
    }
    const { blocks, loaded } = editor;
    const setBlocks = useCallback((edit: (prev: ExperienceBlock[]) => ExperienceBlock[]) => {
        setEditor(prev => ({ ...prev, blocks: edit(prev.blocks) }));
    }, []);

    // The blocks as last loaded or saved. Autosave runs only when they differ, so
    // opening the page never writes anything.
    const savedBlocksRef = useRef(loaded);
    useEffect(() => { savedBlocksRef.current = loaded; }, [loaded]);

    const blocksRef = useRef(blocks);
    useEffect(() => { blocksRef.current = blocks; });

    // The blocks last passed to onSave, whether or not that worked.
    const passedOnRef = useRef(loaded);
    const saveIfChanged = useCallback(() => {
        const resume = initialResumeRef.current;
        if (!resume || blocksRef.current === savedBlocksRef.current) return;
        const previous = savedBlocksRef.current;
        const saving = blocksRef.current;
        savedBlocksRef.current = saving;
        passedOnRef.current = saving;
        void onSaveRef.current([{ ...resume, blocks: saving }]).then(saved => {
            // Still unsaved, so the next edit or leaving the page tries again.
            if (!saved && savedBlocksRef.current === saving) savedBlocksRef.current = previous;
        });
        EventService.trackUsage(TRACKING_EVENTS.RESUMES);
    }, []);

    useEffect(() => {
        const handler = setTimeout(saveIfChanged, 800);
        return () => clearTimeout(handler);
    }, [blocks, saveIfChanged]);

    // Leaving the page cancels the timer above, so save any last edit here.
    useEffect(() => saveIfChanged, [saveIfChanged]);

    // Only until the edit is passed on: ResumeContext watches it from there, also when saving fails.
    useEffect(() => watchEdits({
        isUnsaved: () => blocksRef.current !== savedBlocksRef.current && blocksRef.current !== passedOnRef.current,
        beforeSignOut: { save: saveIfChanged, what: 'your resume' },
    }), [saveIfChanged]);

    const addBlock = useCallback((type: SectionType, initial?: { title?: string; organization?: string; dateRange?: string; credentialType?: ExperienceBlock['credentialType'] }) => {
        if (type === 'summary' && blocks.some(b => b.type === 'summary')) return;
        const newBlock: ExperienceBlock = {
            id: crypto.randomUUID(),
            type,
            title: initial?.title ?? (type === 'summary' ? 'Professional Summary' : ''),
            organization: initial?.organization ?? '',
            ...(type === 'education' && initial?.credentialType ? { credentialType: initial.credentialType } : {}),
            dateRange: initial?.dateRange ?? '',
            bullets: [''],
            isVisible: true
        };
        setBlocks(prev => [...prev, newBlock]);
    }, [blocks, setBlocks]);

    const removeBlock = useCallback((id: string) => {
        setBlocks(prev => prev.filter(b => b.id !== id));
    }, [setBlocks]);

    const updateBlock = useCallback((id: string, field: keyof ExperienceBlock, value: string | string[] | boolean) => {
        setBlocks(prev => prev.map(b => b.id === id ? { ...b, [field]: value } : b));
    }, [setBlocks]);

    const updateBullet = useCallback((blockId: string, index: number, value: string) => {
        setBlocks(prev => prev.map(b => {
            if (b.id !== blockId) return b;
            const newBullets = [...b.bullets];
            newBullets[index] = value;
            return { ...b, bullets: newBullets };
        }));
    }, [setBlocks]);

    const addBullet = useCallback((blockId: string, text: string = '') => {
        setBlocks(prev => prev.map(b => {
            if (b.id !== blockId) return b;
            const newBullets = [...b.bullets];
            if (text !== '' && newBullets.length > 0 && newBullets[newBullets.length - 1] === '') {
                newBullets[newBullets.length - 1] = text;
            } else {
                newBullets.push(text);
            }
            return { ...b, bullets: newBullets };
        }));
    }, [setBlocks]);

    const removeBullet = useCallback((blockId: string, index: number) => {
        setBlocks(prev => prev.map(b => {
            if (b.id !== blockId) return b;
            return { ...b, bullets: b.bullets.filter((_: string, i: number) => i !== index) };
        }));
    }, [setBlocks]);

    const moveBullet = useCallback((blockId: string, index: number, direction: 'up' | 'down') => {
        setBlocks(prev => prev.map(b => {
            if (b.id !== blockId) return b;
            const newBullets = [...b.bullets];
            const targetIndex = direction === 'up' ? index - 1 : index + 1;
            if (targetIndex >= 0 && targetIndex < newBullets.length) {
                [newBullets[index], newBullets[targetIndex]] = [newBullets[targetIndex], newBullets[index]];
            }
            return { ...b, bullets: newBullets };
        }));
    }, [setBlocks]);

    const handleDismissSuggestion = useCallback((suggestionId: string) => {
        if (!initialResume) return;
        const updatedProfile = {
            ...initialResume,
            suggestedUpdates: (initialResume.suggestedUpdates || []).filter((s: ResumeSuggestion) => s.id !== suggestionId)
        };
        onSave([updatedProfile]);
    }, [initialResume, onSave]);

    const handleApplySuggestion = useCallback((suggestion: ResumeSuggestion) => {
        if (suggestion.type === 'add' || suggestion.type === 'update') {
            const summaryBlock = blocks.find(b => b.type === 'summary');
            if (summaryBlock) {
                addBullet(summaryBlock.id, suggestion.suggestion);
            } else {
                const newBlock: ExperienceBlock = {
                    id: crypto.randomUUID(),
                    type: 'summary',
                    title: 'Professional Summary',
                    organization: '',
                    dateRange: '',
                    bullets: [suggestion.suggestion],
                    isVisible: true
                };
                setBlocks(prev => [newBlock, ...prev]);
            }
        }
        handleDismissSuggestion(suggestion.id);
    }, [blocks, setBlocks, addBullet, handleDismissSuggestion]);

    const toggleCurrentBlock = useCallback((blockId: string) => {
        const resume = initialResumeRef.current;
        if (!resume) return;

        const context = resume.candidateProfile;
        const existingIds = context?.currentBlockIds || [];
        const block = blocks.find(b => b.id === blockId);
        if (!block) return;
        const current = !isCurrentEntry(block, existingIds);
        const nextIds = [...existingIds.filter(id => id !== blockId), ...(current ? [blockId] : [])];
        const nextBlocks = blocks.map(b => b.id === blockId ? { ...b, dateRange: withCurrentEnd(b.dateRange, current) } : b);
        setBlocks(() => nextBlocks);

        onSaveRef.current([{
            ...resume,
            blocks: nextBlocks,
            candidateProfile: {
                signals: context?.signals || [],
                stories: context?.stories || [],
                facts: context?.facts || [],
                education: context?.education,
                availability: context?.availability,
                currentBlockIds: nextIds,
                insights: context?.insights || [],
                completedAt: context?.completedAt,
            },
        }]);
    }, [blocks, setBlocks]);

    return {
        blocks,
        movingBlockId,
        setMovingBlockId,
        addBlock,
        removeBlock,
        updateBlock,
        updateBullet,
        addBullet,
        removeBullet,
        moveBullet,
        handleApplySuggestion,
        handleDismissSuggestion,
        toggleCurrentBlock,
        saveIfChanged,
    };
}
