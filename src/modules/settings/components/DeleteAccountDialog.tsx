import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useToast } from '../../../contexts/ToastContext';
import { deleteMyAccount } from '../../../services/accountService';
import { leaveWithoutAsking } from '../../../services/storage/unsavedEdits';
import { getUserFriendlyError } from '../../../utils/errorMessages';

interface DeleteAccountDialogProps {
    trigger: React.ReactNode;
}

export const DeleteAccountDialog: React.FC<DeleteAccountDialogProps> = ({ trigger }) => {
    const { showError } = useToast();
    const [isOpen, setIsOpen] = React.useState(false);
    const [typed, setTyped] = React.useState('');
    const [isDeleting, setIsDeleting] = React.useState(false);

    // Stays open while deleting, so the request can't be lost track of or sent twice.
    const handleOpenChange = (open: boolean) => {
        if (isDeleting) return;
        setIsOpen(open);
        setTyped('');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (typed !== 'DELETE' || isDeleting) return;
        setIsDeleting(true);
        try {
            await deleteMyAccount();
            leaveWithoutAsking();
            window.location.href = '/';
        } catch (error) {
            // Closed first: the overlay would otherwise cover the error message.
            setIsOpen(false);
            setTyped('');
            setIsDeleting(false);
            showError(getUserFriendlyError(error));
        }
    };

    return (
        <Dialog.Root open={isOpen} onOpenChange={handleOpenChange}>
            <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-[100] bg-neutral-900/60 backdrop-blur-sm" />
                <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 bg-white dark:bg-neutral-900 rounded-[2.5rem] shadow-2xl p-10 border border-neutral-200 dark:border-neutral-800">
                    <Dialog.Title className="sr-only">Delete my account</Dialog.Title>
                    <Dialog.Description className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-6">
                        This permanently deletes your account and everything saved in it, and it can&apos;t be undone.
                    </Dialog.Description>
                    <form onSubmit={handleSubmit} className="space-y-6">
                        <input
                            type="text"
                            aria-label="Type DELETE to confirm"
                            placeholder="Type DELETE"
                            autoComplete="off"
                            value={typed}
                            onChange={(e) => setTyped(e.target.value)}
                            className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-neutral-900 dark:text-white py-4 px-6 rounded-2xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-red-600"
                        />
                        <div className="flex gap-4">
                            <Dialog.Close asChild>
                                <button
                                    type="button"
                                    disabled={isDeleting}
                                    className="flex-1 py-4 text-neutral-500 font-bold hover:bg-neutral-50 dark:hover:bg-neutral-800 rounded-2xl transition-all disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                            </Dialog.Close>
                            <button
                                type="submit"
                                disabled={typed !== 'DELETE' || isDeleting}
                                className="flex-1 py-4 bg-red-600 text-white font-bold rounded-2xl hover:bg-red-700 transition-all disabled:opacity-50"
                            >
                                Delete my account
                            </button>
                        </div>
                    </form>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
};
