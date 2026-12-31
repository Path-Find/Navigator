/**
 * Turns the app's own resume and letter previews into PDFs, the way its Download
 * button does (see src/utils/printService.ts). Vite builds the components and
 * styles, and Google Chrome prints them. Both load only when a PDF is asked for.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentProps } from 'react';

type ResumeModule = typeof import('../src/modules/resume/components/ResumePreview');
type LetterModule = typeof import('../src/modules/job/components/cover-letter/CoverLetterPreview');

export type PdfPart =
    | { kind: 'resume'; title: string; props: ComponentProps<ResumeModule['ResumePreview']> }
    | { kind: 'letter'; title: string; props: ComponentProps<LetterModule['CoverLetterPreview']> };
/** `combined` is one file holding its parts in order, each starting on a new page. */
export type PdfDocument = PdfPart | { kind: 'combined'; title: string; parts: PdfPart[] };
export interface RenderedPdf {
    data: Uint8Array;
    pages: number;
    /** Set when the document was meant to use a font that did not load. */
    fontMissing: boolean;
}
export type RenderPdfs = (documents: PdfDocument[]) => Promise<RenderedPdf[]>;

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const FONT = 'Inter';
const FONT_WAIT = 10_000;

/** Full pages of HTML, one per document, with the app's styles inside. */
const buildPages = async (documents: PdfDocument[]): Promise<string[]> => {
    const [{ createServer }, { default: react }, { default: tailwindcss }, { default: autoprefixer }, { createElement }, { renderToStaticMarkup }] = await Promise.all([
        import('vite'), import('@vitejs/plugin-react'), import('@tailwindcss/postcss'), import('autoprefixer'), import('react'), import('react-dom/server'),
    ]);
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'navigator-pdf-'));
    try {
        const vite = await createServer({
            root: REPO,
            configFile: false,
            cacheDir,
            appType: 'custom',
            logLevel: 'silent',
            plugins: [react()],
            // Tailwind looks for class names in the current folder unless told otherwise, and this server can start anywhere.
            css: { postcss: { plugins: [tailwindcss({ base: REPO }), autoprefixer()] } },
            server: { middlewareMode: true, hmr: false, ws: false, watch: null },
            optimizeDeps: { noDiscovery: true, include: [] },
        });
        try {
            const { ResumePreview } = await vite.ssrLoadModule('/src/modules/resume/components/ResumePreview.tsx') as ResumeModule;
            const { CoverLetterPreview } = await vite.ssrLoadModule('/src/modules/job/components/cover-letter/CoverLetterPreview.tsx') as LetterModule;
            const { default: css } = await vite.ssrLoadModule('/src/index.css?inline') as { default: string };
            const fontLink = (await readFile(path.join(REPO, 'index.html'), 'utf8')).match(/<link[^>]*href="https:\/\/fonts\.googleapis\.com\/css2[^>]*>/)?.[0];
            if (!fontLink) throw new Error('No font stylesheet found in index.html.');

            const markup = (part: PdfPart): string => {
                if (part.kind === 'resume') return renderToStaticMarkup(createElement(ResumePreview, part.props));
                // The app prints what is inside the letter's outer box, not the box. React escapes ">" in attributes.
                const box = renderToStaticMarkup(createElement(CoverLetterPreview, part.props));
                return box.slice(box.indexOf('>') + 1, box.lastIndexOf('</div>'));
            };

            return documents.map(document => {
                // Each part sits in the box it has on its own, so it is laid out the same either way.
                const body = (document.kind === 'combined' ? document.parts : [document])
                    .map((part, index) => `<div class="print-container p-4"${index ? ' style="break-before: page"' : ''}>${markup(part)}</div>`)
                    .join('');
                const title = renderToStaticMarkup(createElement('title', null, document.title));
                // No doctype: the app's print window has none either, and adding one changes the layout rules.
                return `<html><head>${title}${fontLink}<style>${css}
                    @media print {
                        @page { margin: 1cm; size: auto; }
                        body { margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    }</style></head><body class="bg-white">${body}</body></html>`;
            });
        } finally {
            await vite.close();
        }
    } finally {
        await rm(cacheDir, { recursive: true, force: true });
    }
};

const countPages = async (data: Uint8Array): Promise<number> => {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    // pdf.js takes over the bytes it is given, so it gets a copy.
    const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
    try {
        return (await task.promise).numPages;
    } finally {
        await task.destroy();
    }
};

export const renderPdfs: RenderPdfs = async documents => {
    const pages = await buildPages(documents);
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch((error: Error) => {
        throw new Error(`Google Chrome is needed to make the PDF, and it didn't start: ${error.message.split('\n')[0]}`);
    });
    try {
        // The text is already escaped; with scripts off and only the font sites reachable, nothing in it can run or load.
        const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
        await context.route('**/*', route => {
            const { protocol, hostname } = new URL(route.request().url());
            return protocol === 'https:' && FONT_HOSTS.includes(hostname) ? route.continue() : route.abort();
        });
        const results: RenderedPdf[] = [];
        for (const html of pages) {
            const page = await context.newPage();
            // Fonts are fetched as the page is laid out. If they never arrive, the check below says so.
            await page.emulateMedia({ media: 'print' });
            await page.setContent(html, { waitUntil: 'networkidle', timeout: FONT_WAIT }).catch((error: Error) => {
                if (error.name !== 'TimeoutError') throw error;
            });
            // tsx wraps named functions in a helper the page doesn't have, so this one keeps to inline arrows.
            const fontMissing = await page.evaluate(font => {
                const used = [...document.body.querySelectorAll('*')].some(element =>
                    getComputedStyle(element).fontFamily.replace(/["']/g, '').split(',')[0] === font
                    && [...element.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim()));
                const statuses = [...document.fonts].filter(face => face.family.replace(/["']/g, '') === font).map(face => face.status);
                return used && (!statuses.includes('loaded') || statuses.includes('error') || statuses.includes('loading'));
            }, FONT);
            const data = await page.pdf({
                format: 'Letter', printBackground: true,
                margin: { top: '1cm', bottom: '1cm', left: '1cm', right: '1cm' },
            });
            results.push({ data, pages: await countPages(data), fontMissing });
            await page.close();
        }
        return results;
    } finally {
        await browser.close();
    }
};
