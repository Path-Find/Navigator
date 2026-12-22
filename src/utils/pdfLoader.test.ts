import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: { workerSrc: '' }, getDocument: vi.fn() }));

import { loadPdfJS } from './pdfLoader';

describe('pdfLoader', () => {
    afterEach(() => { delete window.pdfjsLib; });

    it('uses a copy already on the page', async () => {
        const existing = { some: 'lib' } as unknown as PdfjsLib;
        window.pdfjsLib = existing;
        expect(await loadPdfJS()).toBe(existing);
    });

    it('loads the bundled copy with a worker served by the app', async () => {
        const lib = await loadPdfJS();
        expect(lib.GlobalWorkerOptions.workerSrc).toContain('pdf.worker.min');
        expect(lib.GlobalWorkerOptions.workerSrc).not.toMatch(/^https?:/);
    });
});
