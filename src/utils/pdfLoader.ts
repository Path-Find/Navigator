import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * Loads pdf.js on first use, as its own chunk, so it does not slow down the first page load.
 * It ships with the app rather than coming from a public CDN.
 */
export const loadPdfJS = async (): Promise<PdfjsLib> => {
    if (window.pdfjsLib) return window.pdfjsLib;

    const pdfjsLib = await import('pdfjs-dist') as unknown as PdfjsLib;
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
    return pdfjsLib;
};
