// Grading engine (supports alternative answers + unordered multi-select sets),
// band calculation, analytics breakdown, and Mistake Journal persistence.
import { db } from './db.js';
import { norm, uid, dayKey } from './util.js';
import { toBand } from './band.js';

export const TYPE_LABELS = {
  tfng: 'True / False / Not Given',
  ynng: 'Yes / No / Not Given',
  mcq: 'Multiple Choice',
  mcq_multi: 'Multiple Choice (Multi)',
  matching: 'Matching',
  completion: 'Completion / Fill-in',
};

function matchesSingle(given, acceptedList) {
  const g = norm(given);
  if (!g) return false;
  return acceptedList.some((acc) => {
    // Support optional words in brackets e.g. "(a) book" or slash alternatives "colour/color"
    const parts = String(acc).split('/').map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (norm(p) === g) return true;
      const withoutOptional = norm(p.replace(/\([^)]*\)/g, ''));
      const withOptional = norm(p.replace(/[()]/g, ''));
      if (g === withoutOptional || g === withOptional) return true;
    }
    return false;
  });
}

// Grade an attempt against a test. Returns detailed per-question results, byType stats, score and band.
export function gradeAttempt(test, responses, partFilter = null) {
  const items = [];
  const byType = {};

  const parts = partFilter ? test.parts.filter((p) => p.part === partFilter) : test.parts;

  for (const part of parts) {
    for (const g of part.groups) {
      for (const q of g.questions) {
        if (q.type === 'mcq_multi' && Array.isArray(q.nums)) {
          const picked = Array.isArray(responses[q.num]) ? responses[q.num] : [];
          const expectedSet = new Set((q.answers || []).map((a) => norm(a)));
          const pickedNorm = [...new Set(picked.map((a) => norm(a)))];
          const matched = pickedNorm.filter((p) => expectedSet.has(p));

          q.nums.forEach((n, idx) => {
            const isCorrect = idx < matched.length;
            const givenDisplay = picked[idx] || '';
            const expectedDisplay = (q.answers || [])[idx] || (q.answers || []).join(', ');
            items.push({
              num: n,
              part: part.part,
              type: 'mcq_multi',
              groupHeading: g.heading,
              instructions: g.instructions,
              text: q.text,
              given: givenDisplay,
              expected: q.answers || [],
              expectedDisplay,
              isCorrect,
              groupId: g.id,
              primaryNum: q.num,
            });
            byType.mcq_multi = byType.mcq_multi || { correct: 0, total: 0 };
            byType.mcq_multi.total += 1;
            if (isCorrect) byType.mcq_multi.correct += 1;
          });
        } else {
          const given = responses[q.num] ?? '';
          const expected = q.answers || [];
          const isCorrect = matchesSingle(given, expected);
          items.push({
            num: q.num,
            part: part.part,
            type: q.type,
            groupHeading: g.heading,
            instructions: g.instructions,
            text: q.text,
            given,
            expected,
            expectedDisplay: expected.join(' / '),
            isCorrect,
            groupId: g.id,
            primaryNum: q.num,
          });
          byType[q.type] = byType[q.type] || { correct: 0, total: 0 };
          byType[q.type].total += 1;
          if (isCorrect) byType[q.type].correct += 1;
        }
      }
    }
  }

  items.sort((a, b) => a.num - b.num);
  const raw = items.filter((i) => i.isCorrect).length;
  const total = items.length;
  const band = toBand(raw, total, test.kind || 'academic');

  return { raw, total, band, items, byType };
}

// Save mistakes from a finished attempt into the Mistake Journal
export async function recordMistakes(test, graded) {
  const existing = await db.all('mistakes');
  const existingKeys = new Set(existing.map((m) => `${m.testId}:${m.num}`));
  for (const item of graded.items) {
    if (item.isCorrect) continue;
    const k = `${test.id}:${item.num}`;
    if (existingKeys.has(k)) continue;
    await db.put('mistakes', {
      id: uid('m_'),
      testId: test.id,
      testTitle: test.title,
      part: item.part,
      num: item.num,
      type: item.type,
      text: item.text,
      instructions: item.instructions,
      given: item.given || '(blank)',
      expected: item.expectedDisplay,
      resolved: false,
      createdAt: Date.now(),
      day: dayKey(),
    });
  }
}
