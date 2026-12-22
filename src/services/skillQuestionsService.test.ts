import { expect, it, vi } from 'vitest';

const generate = vi.hoisted(() => vi.fn());
vi.mock('./geminiService', () => ({ generateSkillQuestions: generate }));
import { getSkillVerificationQuestions } from './skillQuestionsService';

it('tries again after a failure instead of keeping the stand-in questions', async () => {
    localStorage.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    generate.mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ questions: ['Real question'] });
    expect(await getSkillVerificationQuestions('GIS', 'expert')).toHaveLength(3);
    expect(await getSkillVerificationQuestions('GIS', 'expert')).toEqual(['Real question']);
    expect(await getSkillVerificationQuestions('GIS', 'expert')).toEqual(['Real question']);
    expect(generate).toHaveBeenCalledTimes(2);
});
