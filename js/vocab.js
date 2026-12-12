// Vocabulary Library + SM-2 Spaced Repetition + Topic Packs + Anki/CSV export.
import { db } from './db.js';
import { uid, lemma, dayKey } from './util.js';
import { vocabExtras, hasAI } from './ai.js';

export async function getAllVocab() {
  const list = await db.all('vocab');
  return list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export async function findSavedWord(word) {
  const key = lemma(word);
  const all = await db.all('vocab');
  return all.find((c) => lemma(c.word) === key || lemma(c.base || '') === key) || null;
}

export async function saveWordCard(data) {
  const existing = await findSavedWord(data.base || data.word);
  const card = {
    id: existing?.id || uid('v_'),
    word: data.word,
    base: data.base || data.word.toLowerCase(),
    pos: data.pos || '',
    ipa: data.ipa || '',
    cefr: data.cefr || '',
    original: data.original || [],
    context: data.context || '',
    simple: data.simple || '',
    synonyms: data.synonyms || [],
    phrase: data.phrase || '',
    sentence: data.sentence || '',
    testId: data.testId || '',
    testTitle: data.testTitle || '',
    part: data.part || 1,
    topic: data.topic || existing?.topic || 'General',
    note: data.note ?? existing?.note ?? '',
    examples: existing?.examples || data.examples || [],
    family: existing?.family || data.family || [],
    collocations: existing?.collocations || data.collocations || [],
    savedAt: existing?.savedAt || Date.now(),
    savedDay: existing?.savedDay || dayKey(),
    // SM-2 state
    ease: existing?.ease ?? 2.5,
    interval: existing?.interval ?? 0,
    reps: existing?.reps ?? 0,
    due: existing?.due ?? Date.now(),
  };
  await db.put('vocab', card);

  // Enrich in background with extra IELTS examples, word family & collocations
  if (!card.examples.length && (await hasAI())) {
    vocabExtras(card.base || card.word, card.context || card.original?.[0]?.meaning || '')
      .then(async (ex) => {
        const fresh = await db.get('vocab', card.id);
        if (!fresh) return;
        fresh.examples = ex.examples || [];
        fresh.family = ex.family || [];
        fresh.collocations = ex.collocations || [];
        await db.put('vocab', fresh);
      })
      .catch(() => {});
  }
  return card;
}

export async function deleteWordCard(id) {
  await db.del('vocab', id);
}

// SM-2 algorithm: quality 1 (Again), 3 (Hard), 4 (Good), 5 (Easy)
export async function reviewCard(card, quality) {
  let { ease = 2.5, interval = 0, reps = 0 } = card;
  if (quality < 3) {
    reps = 0;
    interval = 1;
  } else {
    if (reps === 0) interval = 1;
    else if (reps === 1) interval = 6;
    else interval = Math.round(interval * ease);
    reps += 1;
  }
  ease = Math.max(1.3, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));
  const updated = {
    ...card,
    ease: Number(ease.toFixed(2)),
    interval,
    reps,
    lastReviewed: Date.now(),
    due: Date.now() + interval * 86400000,
  };
  await db.put('vocab', updated);
  return updated;
}

export function getDueCards(cards) {
  const now = Date.now();
  return cards.filter((c) => (c.due || 0) <= now);
}

// Export helpers (Anki TSV & CSV)
export function exportVocabTSV(cards) {
  const clean = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  const rows = cards.map((c) => {
    const front = `${clean(c.word)} ${c.ipa ? `(${clean(c.ipa)})` : ''} — ${clean(c.pos)}`;
    const back = [
      c.context ? `In context: ${clean(c.context)}` : '',
      c.original?.[0]?.meaning ? `Original: ${clean(c.original[0].meaning)}` : '',
      c.sentence ? `Passage: "${clean(c.sentence)}"` : '',
      c.examples?.length ? `Examples: ${c.examples.map(clean).join(' | ')}` : '',
      c.synonyms?.length ? `Synonyms: ${c.synonyms.join(', ')}` : '',
    ].filter(Boolean).join('<br>');
    return `${front}\t${back}`;
  });
  return rows.join('\n');
}

export function exportVocabCSV(cards) {
  const q = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
  const header = ['Word', 'POS', 'IPA', 'CEFR', 'Original Meaning', 'Meaning in Context', 'Passage Sentence', 'Synonyms', 'Examples', 'Topic', 'Note'].join(',');
  const rows = cards.map((c) => [
    c.word,
    c.pos,
    c.ipa,
    c.cefr,
    (c.original || []).map((o) => o.meaning).join('; '),
    c.context,
    c.sentence,
    (c.synonyms || []).join('; '),
    (c.examples || []).join(' | '),
    c.topic,
    c.note,
  ].map(q).join(','));
  return [header, ...rows].join('\n');
}
