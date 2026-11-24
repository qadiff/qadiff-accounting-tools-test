import { type TestInfo } from '@playwright/test';
import { type Lesson, type WebReport } from './reference.js';

export interface CoverageTopic {
  id: string;
  title: string;
  grade: number;
  category: string;
  section: string;
  page: number;
  source: { label: string; url: string };
  lessonIds: string[];
}

interface EvidenceAttachments {
  'lesson-evidence': {
    lesson: Lesson;
    actual: WebReport;
    expected: WebReport;
    answers: Record<string, string>;
  };
  'curriculum-evidence': {
    edition: string;
    sourceUrl: string;
    officialPositions: number;
    topics: CoverageTopic[];
    lessonIds: string[];
  };
}

export async function attachEvidence<Name extends keyof EvidenceAttachments>(
  testInfo: TestInfo,
  name: Name,
  payload: EvidenceAttachments[Name],
): Promise<void> {
  if (process.env.ACCOUNTING_EVIDENCE_EXPORT !== '1') return;
  await testInfo.attach(name, { body: JSON.stringify(payload), contentType: 'application/json' });
}
