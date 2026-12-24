import type { Semester } from '../types';

/** A fail counts as zero. Anything else we can't score (Pass, W, transfer credit) isn't part of a GPA. */
const failedOrUngraded = (grade: string): number | null => ['E', 'F', 'FAIL'].includes(grade) ? 0 : null;

const yorkLetter = (percent: number): string =>
    percent >= 90 ? 'A+' : percent >= 80 ? 'A' : percent >= 75 ? 'B+' : percent >= 70 ? 'B'
        : percent >= 65 ? 'C+' : percent >= 60 ? 'C' : percent >= 55 ? 'D+' : percent >= 50 ? 'D' : 'F';

export const GPA_SCALES = {
    'OMSAS': {
        name: '4.0 (OMSAS/Ontario)',
        map: (grade: string | number): number | null => {
            if (typeof grade === 'number') {
                if (grade >= 90) return 4.0;
                if (grade >= 85) return 3.9;
                if (grade >= 80) return 3.7;
                if (grade >= 77) return 3.3;
                if (grade >= 73) return 3.0;
                if (grade >= 70) return 2.7;
                if (grade >= 67) return 2.3;
                if (grade >= 63) return 2.0;
                if (grade >= 60) return 1.7;
                if (grade >= 57) return 1.3;
                if (grade >= 53) return 1.0;
                if (grade >= 50) return 0.7;
                return 0.0;
            }
            const g = grade.toUpperCase().trim();
            if (['A+', 'A*'].includes(g)) return 4.0;
            if (g === 'A') return 3.9;
            if (g === 'A-') return 3.7;
            if (g === 'B+') return 3.3;
            if (g === 'B') return 3.0;
            if (g === 'B-') return 2.7;
            if (g === 'C+') return 2.3;
            if (g === 'C') return 2.0;
            if (g === 'C-') return 1.7;
            if (g === 'D+') return 1.3;
            if (g === 'D') return 1.0;
            if (g === 'D-') return 0.7;
            return failedOrUngraded(g);
        }
    },
    'YORK': {
        name: '9.0 (York)',
        map: (grade: string | number): number | null => {
            if (typeof grade === 'number') {
                if (grade > 9) return GPA_SCALES.YORK.map(yorkLetter(grade));
                if (grade === 9) return 4.0;
                if (grade === 8) return 3.8;
                if (grade === 7) return 3.3;
                if (grade === 6) return 3.0;
                if (grade === 5) return 2.3;
                if (grade === 4) return 2.0;
                if (grade === 3) return 1.3;
                if (grade === 2) return 1.0;
                return 0.0;
            }
            const g = grade.toUpperCase().trim();
            if (g === 'A+') return 4.0;
            if (g === 'A') return 3.8;
            if (g === 'B+') return 3.3;
            if (g === 'B') return 3.0;
            if (g === 'C+') return 2.3;
            if (g === 'C') return 2.0;
            if (g === 'D+') return 1.3;
            if (g === 'D') return 1.0;
            return failedOrUngraded(g);
        }
    },
    'STANDARD_4': {
        name: '4.0 Standard',
        map: (grade: string | number): number | null => {
            if (typeof grade === 'number') return grade <= 4.0 ? grade : (grade / 100) * 4;
            const g = grade.toUpperCase().trim();
            const map: Record<string, number> = { 'A+': 4.0, 'A': 4.0, 'A-': 3.7, 'B+': 3.3, 'B': 3.0, 'B-': 2.7, 'C+': 2.3, 'C': 2.0, 'C-': 1.7, 'D+': 1.3, 'D': 1.0, 'D-': 0.7 };
            return map[g] ?? failedOrUngraded(g);
        }
    }
};

export type ScaleKey = keyof typeof GPA_SCALES;

/** Grade points on the chosen scale, or null when the course doesn't count toward a GPA. */
export const getGradePoint = (grade: string | number, scaleKey: ScaleKey = 'OMSAS'): number | null => {
    // Transcripts store every grade as text, percentages included ("85", "85%").
    const number = typeof grade === 'string' ? grade.match(/^\s*(\d+(?:\.\d+)?)\s*%?\s*$/)?.[1] : undefined;
    return GPA_SCALES[scaleKey].map(number === undefined ? grade : Number(number));
};

const TERMS = ['fall', 'fw', 'summer', 'spring', 'winter'];
const termOrder = ({ term, year }: Semester): number => {
    const position = TERMS.findIndex(name => String(term ?? '').toLowerCase().includes(name));
    return (Number(year) || 0) * 10 + (position < 0 ? 0 : TERMS.length - position);
};

/** Newest first, whichever way round the transcript listed them. */
export const newestFirst = (semesters: Semester[]): Semester[] =>
    [...semesters].sort((a, b) => termOrder(b) - termOrder(a));

/** Two full-time years: 10 credits where a course is worth 0.5, 60 where it is worth 3. */
export const lastTwoYearsCredits = (credits: number[]): number => {
    const sorted = [...credits].sort((a, b) => a - b);
    return (sorted[Math.floor(sorted.length / 2)] ?? 0) >= 2 ? 60 : 10;
};
