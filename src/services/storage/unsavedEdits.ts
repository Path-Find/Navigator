/** Edits that are only on screen, so closing the page or signing out would lose them. */
interface Edits {
    /** Asked at the moment it matters, so this must look at what is there now. */
    isUnsaved: () => boolean;
    /** Never rejects: `isUnsaved` tells whether it worked. */
    save: () => unknown;
    /** As in "changes to your resume aren't saved". */
    what: string;
}

const watched = new Set<Edits>();

/** Returns a function that stops watching. */
export const watchEdits = (edits: Edits) => {
    watched.add(edits);
    return () => { watched.delete(edits); };
};

/** Tries to save everything still on screen, and names the first thing that couldn't be. */
export const saveEdits = async (): Promise<string | undefined> => {
    // Newest first: an open editor hands its edits to the provider around it, which was there before.
    for (const edits of [...watched].reverse()) {
        if (edits.isUnsaved()) await edits.save();
    }
    return [...watched].find(edits => edits.isUnsaved())?.what;
};
