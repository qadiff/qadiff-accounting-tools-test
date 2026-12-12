import { readFileSync, readdirSync } from 'node:fs';

/** The independent expectations of one lesson in a course fixture, `fixtures/grade-*.json`. */
export interface ExpectedLesson {
  netIncome: string;
  assets: string;
  liabilities: string;
  cash: string;
  operating: string;
  investing: string;
  financing: string;
  initialMatchesExample?: boolean;
  balances?: Record<string, string>;
  answers: Record<string, string>;
  /** The English of each choice question's correct option, read and checked against the Japanese answer. */
  englishAnswers?: Record<string, string>;
}

const directory = new URL('../fixtures/', import.meta.url);

/** The expectations of every lesson in the course fixtures, by lesson id. */
export const expectedLessons = new Map<string, ExpectedLesson>();
for (const course of readdirSync(directory).filter(name => /^grade-[123](?:-[a-z]+)*\.json$/.test(name)).sort()) {
  const expectations: Record<string, ExpectedLesson> = JSON.parse(readFileSync(new URL(course, directory), 'utf8'));
  if (!Object.keys(expectations).length) throw new Error('No expectations in ' + course);
  for (const [id, example] of Object.entries(expectations)) {
    if (expectedLessons.has(id)) throw new Error('Duplicate fixture ID ' + id);
    expectedLessons.set(id, example);
  }
}
