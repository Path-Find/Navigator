import React from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { useToast } from '../../../contexts/ToastContext';
import { useResumeContext } from '../../resume/context/ResumeContext';
import type { FormAnswer } from '../../resume/types';

// The same limits as save_form_answers in mcp/tools.ts, so Claude can still update an answer edited here.
const LIMITS = { question: 500, answer: 2000, note: 500 };

const FIELDS = [
    { key: 'question', label: 'Question', rows: 2, required: true },
    { key: 'answer', label: 'Answer', rows: 5, required: true },
    { key: 'note', label: 'Note', rows: 2, required: false },
] as const;

const ICON_BUTTON = 'p-1.5 rounded-lg text-neutral-400 hover:bg-white/70 dark:hover:bg-neutral-900/50 transition-colors disabled:opacity-50';

interface RowProps {
    item: FormAnswer;
    isSaving: boolean;
    /** Resolve to false when nothing was saved. */
    onSave: (next: FormAnswer) => Promise<boolean>;
    onDelete: () => void;
    editRef: (button: HTMLButtonElement | null) => void;
}

const FormAnswerRow: React.FC<RowProps> = ({ item, isSaving, onSave, onDelete, editRef }) => {
    const [draft, setDraft] = React.useState<Record<keyof typeof LIMITS, string> | null>(null);
    const editButton = React.useRef<HTMLButtonElement | null>(null);
    const wasEditing = React.useRef(false);

    // Saving or cancelling puts keyboard focus back where editing started.
    React.useEffect(() => {
        if (draft) wasEditing.current = true;
        else if (wasEditing.current) {
            wasEditing.current = false;
            editButton.current?.focus();
        }
    }, [draft]);

    const isComplete = Boolean(draft?.question.trim() && draft.answer.trim());

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!draft || !isComplete || isSaving) return;
        const question = draft.question.trim();
        const answer = draft.answer.trim();
        const note = draft.note.trim();
        // Saving an untouched draft could overwrite a newer answer from Claude.
        const isUnchanged = question === item.question && answer === item.answer && note === (item.note ?? '');
        // Spreading the item keeps its ID, which scored jobs link to.
        if (isUnchanged || await onSave({ ...item, question, answer, note: note || undefined })) setDraft(null);
    };

    return (
        <li className="rounded-2xl bg-neutral-50/70 dark:bg-neutral-500/10 border border-neutral-100 dark:border-neutral-500/20 px-4 py-3">
            {draft ? (
                <form
                    aria-label={`Edit answer: ${item.question}`}
                    onSubmit={event => { void submit(event); }}
                    onKeyDown={event => { if (event.key === 'Escape' && !isSaving) setDraft(null); }}
                    className="space-y-3"
                >
                    {FIELDS.map(field => (
                        <label key={field.key} className="block text-xs font-bold text-neutral-600 dark:text-neutral-300">
                            {field.label}
                            <textarea
                                autoFocus={field.key === 'question'}
                                required={field.required}
                                rows={field.rows}
                                maxLength={LIMITS[field.key]}
                                value={draft[field.key]}
                                onChange={event => setDraft({ ...draft, [field.key]: event.target.value })}
                                className="mt-2 block w-full resize-y bg-white dark:bg-neutral-900/50 border border-neutral-100 dark:border-neutral-500/20 rounded-xl px-3 py-3 text-sm font-medium leading-relaxed text-neutral-900 dark:text-white focus:ring-2 focus:ring-neutral-500/20 focus:border-neutral-500 outline-none transition-all"
                            />
                        </label>
                    ))}
                    <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" disabled={isSaving} onClick={() => setDraft(null)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="subtle" size="sm" disabled={!isComplete}>
                            Save
                        </Button>
                    </div>
                </form>
            ) : (
                <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1 break-words">
                        <p className="text-xs font-bold text-neutral-600 dark:text-neutral-300">{item.question}</p>
                        <p className="mt-1 text-sm whitespace-pre-line line-clamp-3 text-neutral-800 dark:text-neutral-100">{item.answer}</p>
                        {item.note && <p className="mt-1 text-xs text-neutral-400 line-clamp-2">{item.note}</p>}
                    </div>
                    <div className="flex shrink-0">
                        <button
                            type="button"
                            ref={button => { editButton.current = button; editRef(button); }}
                            disabled={isSaving}
                            onClick={() => setDraft({ question: item.question, answer: item.answer, note: item.note ?? '' })}
                            aria-label={`Edit answer: ${item.question}`}
                            className={`${ICON_BUTTON} hover:text-neutral-700 dark:hover:text-neutral-200`}
                        >
                            <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                            type="button"
                            disabled={isSaving}
                            onClick={onDelete}
                            aria-label={`Remove answer: ${item.question}`}
                            className={`${ICON_BUTTON} hover:text-rose-500`}
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            )}
        </li>
    );
};

/** The answers to application-form questions that Claude saved, which live on the first resume. */
export const FormAnswerList: React.FC = () => {
    const { resumes, handleUpdateResume } = useResumeContext();
    const { showSuccess } = useToast();
    const [isSaving, setIsSaving] = React.useState(false);
    const editButtons = React.useRef(new Map<string, HTMLButtonElement>());
    const focusAfterSave = React.useRef<string | null>(null);
    const primaryResume = resumes[0];
    const answers = primaryResume?.formAnswers ?? [];

    // Buttons can only take focus once they are enabled again.
    React.useEffect(() => {
        if (isSaving || !focusAfterSave.current) return;
        editButtons.current.get(focusAfterSave.current)?.focus();
        focusAfterSave.current = null;
    });

    if (!primaryResume || answers.length === 0) return null;

    const store = async (formAnswers: FormAnswer[], focusOn?: (isSaved: boolean) => string | null) => {
        setIsSaving(true);
        const isSaved = await handleUpdateResume({ ...primaryResume, formAnswers });
        focusAfterSave.current = focusOn?.(isSaved) ?? null;
        setIsSaving(false);
        return isSaved;
    };

    const remove = async (index: number) => {
        const { id } = answers[index];
        const neighbour = (answers[index + 1] ?? answers[index - 1])?.id ?? null;
        // A delete that failed comes back, so focus returns to it.
        const isSaved = await store(answers.filter(item => item.id !== id), saved => saved ? neighbour : id);
        if (isSaved) showSuccess('Removed from your reusable profile.');
    };

    return (
        <section className="mt-8 bg-white dark:bg-neutral-900/50 rounded-3xl border border-neutral-100 dark:border-neutral-500/20 p-5 sm:p-8 shadow-sm">
            <h4 className="font-bold text-neutral-900 dark:text-white tracking-tight mb-4">Form answers</h4>
            <ul className="space-y-3">
                {answers.map((item, index) => (
                    <FormAnswerRow
                        key={item.id}
                        item={item}
                        isSaving={isSaving}
                        onSave={next => store(answers.map(other => other.id === next.id ? next : other))}
                        onDelete={() => { void remove(index); }}
                        editRef={button => {
                            if (button) editButtons.current.set(item.id, button);
                            else editButtons.current.delete(item.id);
                        }}
                    />
                ))}
            </ul>
        </section>
    );
};
