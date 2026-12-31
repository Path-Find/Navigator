import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import { renderPdfs, type PdfPart } from './renderPdf';

/** Every page's words, each with where it sits and how big it is. */
const readPages = async (data: Uint8Array): Promise<{ str: string; transform: number[] }[][]> => {
    const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
    const document = await task.promise;
    const pages = [];
    for (let number = 1; number <= document.numPages; number++) {
        const { items } = await (await document.getPage(number)).getTextContent();
        // Rounded, because the same spot can differ in the last decimal between files.
        pages.push(items.flatMap(item => ('str' in item ? [{ str: item.str, transform: (item.transform as number[]).map(value => Math.round(value * 100)) }] : [])));
    }
    await task.destroy();
    return pages;
};
const readText = async (data: Uint8Array): Promise<string> =>
    (await readPages(data))[0].map(item => item.str).join(' ').replace(/\s+/g, ' ');

// Starts the real Google Chrome with no way to reach the internet, so it also shows what a missing font does.
it.skipIf(!existsSync('/Applications/Google Chrome.app'))(
    'prints the app\'s resume and letter, keeps text as text and says when the font is missing', async () => {
        const launch = chromium.launch.bind(chromium);
        const started = vi.spyOn(chromium, 'launch').mockImplementation(options =>
            launch({ ...options, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] }));
        const header = { name: 'Sam Lee', email: 'sam@example.com', phone: '555-0100' };
        const documents: PdfPart[] = [
            {
                kind: 'resume', title: 'Resume - A & B', props: {
                    header, blocks: [{
                        id: 'work-1', type: 'work', title: 'Planning Assistant', organization: 'City', dateRange: '2024', isVisible: true,
                        bullets: ['Mapped <b>routes</b> & stops', '<script>document.body.textContent = "HACKED"</script>'],
                    }],
                },
            },
            {
                kind: 'letter', title: 'Cover Letter', props: {
                    id: 'letter', content: 'I plan <img src="https://example.com/x.png"> routes.\n\nSincerely,\nSam Lee\n\nP.S. I start in May.', date: 'January 5, 2026',
                    roleTitle: 'Transit Planner', companyName: 'Metro', userProfile: header,
                },
            },
        ];
        const [resume, letter, combined] = await renderPdfs([
            ...documents, { kind: 'combined', title: 'Application', parts: [documents[1], documents[0]] },
        ]);
        // One file holds the letter's page, then the resume's, each exactly as on its own.
        expect(combined).toMatchObject({ pages: 2, fontMissing: true });
        expect(await readPages(combined.data)).toEqual([...await readPages(letter.data), ...await readPages(resume.data)]);
        expect(resume).toMatchObject({ pages: 1, fontMissing: false });
        expect(letter).toMatchObject({ pages: 1, fontMissing: true });
        const resumeText = await readText(resume.data);
        expect(resumeText).toContain('Mapped <b>routes</b> & stops');
        expect(resumeText).toContain('<script>document.body.textContent');
        const letterText = await readText(letter.data);
        for (const words of ['January 5, 2026', 'Dear Hiring Manager,', 'I plan <img src="https://example.com/x.png"> routes.', 'Sincerely,', 'P.S. I start in May.']) {
            expect(letterText).toContain(words);
        }
        expect((await started.mock.results[0].value).isConnected()).toBe(false);
    }, 60_000);
