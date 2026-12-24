import { describe, it, expect, vi, beforeEach, afterEach, type MockedFunction } from 'vitest';
import { parseResumeFile, tailorExperienceBlock } from './resumeAiService';
import * as aiCore from './aiCore';
import { ERROR_MESSAGES } from '../../utils/errorMessages';

// Mock aiCore
vi.mock('./aiCore', () => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    callWithRetry: vi.fn(async (fn: (arg: any) => Promise<unknown>) => fn({})),
    getModel: vi.fn(),
    cleanJsonOutput: vi.fn((text: string) => text),
    AI_MODELS: { EXTRACTION: 'gemini-1.5-flash' }
}));

describe('resumeAiService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid' });

        // Mock window.pdfjsLib
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).pdfjsLib = {
            getDocument: vi.fn(() => ({
                promise: Promise.resolve({
                    numPages: 2,
                    getPage: vi.fn(async (i: number) => ({
                        getTextContent: vi.fn(async () => ({
                            items: [{ str: `Page ${i} Content` }]
                        }))
                    }))
                })
            }))
        };
    });

    afterEach(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (window as any).pdfjsLib;
    });

    it('parses PDF resume correctly and extracts text in order', async () => {
        const generateContentMock = vi.fn().mockResolvedValue({
            response: {
                text: () => JSON.stringify([{ id: '1', title: 'Software Engineer', organization: 'Tech Co', bullets: ['Bullet 1'], isVisible: true }])
            }
        });

        (aiCore.getModel as MockedFunction<typeof aiCore.getModel>).mockResolvedValue({
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            generateContent: generateContentMock as any
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any);

        const base64 = 'dummyBase64';
        const mimeType = 'application/pdf';

        await parseResumeFile(base64, mimeType);

        expect(generateContentMock).toHaveBeenCalled();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const callArgs = generateContentMock.mock.calls[0][0] as any;
        const promptParts = callArgs.contents[0].parts;

        // Find the part with "RESUME CONTENT:"
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const resumeContentPart = promptParts.find((p: any) => p.text && p.text.includes('RESUME CONTENT:'));
        expect(resumeContentPart).toBeDefined();

        const extractedText = resumeContentPart.text;

        // Verify order of extracted text
        const index1 = extractedText.indexOf('Page 1 Content');
        const index2 = extractedText.indexOf('Page 2 Content');

        expect(index1).not.toBe(-1);
        expect(index2).not.toBe(-1);
        expect(index1).toBeLessThan(index2);
    });

    const reply = (text: string) => vi.mocked(aiCore.getModel).mockResolvedValue({
        generateContent: vi.fn().mockResolvedValue({ response: { text: () => text } }),
    } as unknown as Awaited<ReturnType<typeof aiCore.getModel>>);

    it('makes incomplete entries in the reply safe to use', async () => {
        reply('[null, {"type": "work", "title": "Baker"}]');
        expect(await parseResumeFile('x', 'image/png')).toEqual([
            { id: 'test-uuid', type: 'work', title: 'Baker', organization: '', dateRange: '', bullets: [], isVisible: true },
        ]);
    });

    it('fails when the reply is not a list, so the import does not look done', async () => {
        reply('{"blocks": []}');
        await expect(parseResumeFile('x', 'image/png')).rejects.toThrow();
    });

    const tailor = () => tailorExperienceBlock({ id: 'b1', type: 'work', title: 'Planner', organization: 'City', dateRange: '2022', bullets: ['Routes'], isVisible: true }, 'Plan', []);

    it.each(['{"bullets": ["Planned routes"]}', '"Planned routes"', 'null', '[]', '[{"text": "Planned routes"}]'])('refuses a tailoring reply with no list of bullets in it: %s', async text => {
        reply(text);
        await expect(tailor()).rejects.toThrow(ERROR_MESSAGES.UNKNOWN_ERROR);
    });

    it('keeps only the text in a list of tailored bullets', async () => {
        reply('["Planned routes", null, {}, " "]');
        expect(await tailor()).toEqual(['Planned routes']);
    });
});
