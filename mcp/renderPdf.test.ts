import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it, vi } from 'vitest';
import { renderPdfs } from './renderPdf';

const readText = async (data: Uint8Array): Promise<string> => {
    const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
    const document = await task.promise;
    const { items } = await (await document.getPage(1)).getTextContent();
    await task.destroy();
    return items.map(item => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ');
};

// Starts the real Google Chrome with no way to reach the internet, so it also shows what a missing font does.
it.skipIf(!existsSync('/Applications/Google Chrome.app'))(
    'prints the app\'s resume and letter, keeps text as text and says when the font is missing', async () => {
        const launch = chromium.launch.bind(chromium);
        const started = vi.spyOn(chromium, 'launch').mockImplementation(options =>
            launch({ ...options, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] }));
        const header = { name: 'Sam Lee', email: 'sam@example.com', phone: '555-0100' };
        const [resume, letter] = await renderPdfs([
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
        ]);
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
