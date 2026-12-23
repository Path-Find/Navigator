/** Where the PDF tool may write, and what it calls the files. */
import { lstat, mkdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_PART_BYTES = 60;

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The real path of a folder that may not exist yet: links are followed as far as it does exist. */
const resolveReal = async (folder: string): Promise<{ existing: string; full: string }> => {
    try {
        const existing = await realpath(folder);
        return { existing, full: existing };
    } catch (error) {
        if (!isMissing(error) || path.dirname(folder) === folder) throw error;
        const parent = await resolveReal(path.dirname(folder));
        return { existing: parent.existing, full: path.join(parent.full, path.basename(folder)) };
    }
};

/** Checks the folder without making it. This repo is public, so a resume must never land in it. */
export const resolveOutputFolder = async (folder: string): Promise<string> => {
    const expanded = folder === '~' || folder.startsWith('~/') ? path.join(homedir(), folder.slice(1)) : folder;
    if (!path.isAbsolute(expanded)) throw new Error('The folder must be a full path, such as ~/Documents/Applications.');
    const { existing, full } = await resolveReal(path.resolve(expanded));
    // Comparing the folders themselves, not their names, also covers different upper and lower case.
    const repo = await stat(REPO);
    for (let current = existing; ; current = path.dirname(current)) {
        const { dev, ino } = await stat(current);
        if (dev === repo.dev && ino === repo.ino) throw new Error("That folder is inside Navigator's code, which is public. Choose one outside it.");
        if (path.dirname(current) === current) break;
    }
    if (!(await stat(existing)).isDirectory()) throw new Error(`${existing} is a file, not a folder.`);
    return full;
};

/** Joins the parts with dashes, keeping only letters and digits, so no part can point to another folder. */
export const pdfFileName = (...parts: (string | null | undefined)[]): string => {
    const cleaned = parts.map(part => {
        let word = (part ?? '').normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-');
        while (Buffer.byteLength(word) > MAX_PART_BYTES) word = [...word].slice(0, -1).join('');
        return word.replace(/^-+|-+$/g, '');
    });
    return `${cleaned.filter(Boolean).join('-') || 'Document'}.pdf`;
};

export const refuseExisting = async (files: string[]): Promise<void> => {
    for (const file of files) {
        const found = await lstat(file).then(() => true, error => {
            if (isMissing(error)) return false;
            throw error;
        });
        if (found) throw new Error(`${file} already exists. Ask the user before replacing it, then pass overwrite: true.`);
    }
};

/** Replaces a link rather than following it, so an overwrite can't reach outside the folder. */
export const writePdf = async (file: string, data: Uint8Array, overwrite: boolean): Promise<void> => {
    await mkdir(path.dirname(file), { recursive: true });
    if (!overwrite) return await writeFile(file, data, { flag: 'wx' });
    const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
    try {
        await writeFile(temporary, data, { flag: 'wx' });
        await rename(temporary, file);
    } finally {
        await rm(temporary, { force: true });
    }
};
