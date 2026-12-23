import { describe, expect, it } from 'vitest';
import type { DistilledJob } from '../../types';
import { buildJobCandidateContext, detectAiBan, normalizeJobRequirements, preCleanJobText } from './jobContext';

describe('preCleanJobText', () => {
    it('keeps duties and long paragraphs that mention email, logos or a link', () => {
        const posting = [
            'Geological Assistant',
            'Strong technological skills',
            '- Email residents',
            'Respond to questions raised by members of the public via telephone, email or in-person site visits',
            `${'Plan bus routes for the region and report to council. '.repeat(12)}See www.example.com`,
            'Email: jobs@example.com',
        ].join('\n');
        expect(preCleanJobText(posting)).toBe(posting);
    });

    it('still drops page labels', () => {
        expect(preCleanJobText('Menu\nShare on LinkedIn\nEmail\nCompany logo\nApply now\n© 2026 City\nPlan routes')).toBe('Plan routes');
    });
});

describe('detectAiBan', () => {
    it.each([
        'While our system includes AI-powered features, we do not use AI to screen, assess, or select applicants.',
        'The City does not use artificial intelligence in reviewing applications.',
    ])('ignores how the employer uses AI: %s', text => expect(detectAiBan(text).isBanned).toBe(false));

    it.each([
        'Do not use AI to write your application.',
        'We do not use AI to screen applicants. Applicants must not submit AI-generated cover letters.',
        'We ask that you do not use AI in your application.',
        'Use of ChatGPT is prohibited.',
    ])('still catches a ban: %s', text => expect(detectAiBan(text).isBanned).toBe(true));
});

it('does not turn a preferred requirement into a required one when a job is read back', () => {
    const once = normalizeJobRequirements({ requirements: [
        { text: 'Planning degree', category: 'education', priority: 'preferred' },
        { text: 'Valid G licence', category: 'other', priority: 'hard_gate' },
    ] });
    expect(normalizeJobRequirements(once).requirements).toEqual(once.requirements);
});

it('does not match a skill on a generic word', () => {
    const skill = (name: string) => ({ id: name, user_id: 'u', name, proficiency: 'comfortable' as const, created_at: '', updated_at: '' });
    const job = { roleTitle: 'Planner', companyName: 'City', keySkills: ['Data management', 'Excel'], coreResponsibilities: ['Support operations'] } as unknown as DistilledJob;
    const { prompt } = buildJobCandidateContext([], ['Inventory Management', 'Retail Operations', 'Microsoft Excel'].map(skill), null, job);
    expect(prompt).toContain('Microsoft Excel');
    expect(prompt).not.toMatch(/Inventory|Retail/);
});
