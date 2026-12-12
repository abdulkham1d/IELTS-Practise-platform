// Drills & Trainers:
// 1. TFNG / YNNG Trainer (pulls statements across all imported tests + AI trap explanation)
// 2. Skimming & Scanning timed drill ("Find which paragraph mentions X in 30s")
// 3. Mistake Journal (review & resolve past wrong answers)
// 4. Vocabulary Trainer (SM-2 Flashcards, Context Gap-Fill, Type-the-Word)
import { db } from './db.js';
import { h, toast, norm, fmtTime } from './util.js';
import { explainAnswer, speak, hasAI } from './ai.js';
import { reviewCard, getDueCards } from './vocab.js';

// ---- 1. TFNG / YNNG Trainer ---------------------------------------------
export async function renderTFNGTrainer(container) {
  const tests = await db.all('tests');
  const pool = [];
  for (const t of tests) {
    for (const part of t.parts || []) {
      const passageText = part.paragraphs.map((p) => (p.label ? `[${p.label}] ` : '') + p.text).join('\n\n');
      for (const g of part.groups || []) {
        if (g.type !== 'tfng' && g.type !== 'ynng') continue;
        for (const q of g.questions || []) {
          if (!q.answers?.length) continue;
          pool.push({
            testTitle: t.title,
            partTitle: part.title,
            passageText,
            instructions: g.instructions,
            type: g.type,
            options: q.options,
            text: q.text,
            answer: q.answers[0],
          });
        }
      }
    }
  }

  container.innerHTML = '';
  if (!pool.length) {
    container.append(h('div', { class: 'empty-card' },
      h('h3', {}, 'No True/False/Not Given questions yet'),
      h('p', {}, 'Import an IELTS HTML reading test first and this trainer will automatically build a drill deck from it.'),
    ));
    return;
  }

  // Shuffle
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  let idx = 0;
  let score = 0;
  let answered = 0;

  const draw = () => {
    container.innerHTML = '';
    const item = pool[idx % pool.length];
    const fb = h('div', { class: 'drill-fb' });
    const passToggle = h('details', { class: 'drill-passage' },
      h('summary', {}, `Show passage: ${item.partTitle}`),
      h('div', { class: 'drill-passage__body' }, item.passageText),
    );

    let locked = false;
    const optBtns = item.options.map((opt) =>
      h('button', {
        class: 'btn btn--secondary',
        onclick: async (e) => {
          if (locked) return;
          locked = true;
          answered++;
          const ok = norm(opt) === norm(item.answer);
          if (ok) score++;
          e.currentTarget.classList.add(ok ? 'btn--ok' : 'btn--err');

          fb.innerHTML = '';
          fb.append(
            h('p', { class: ok ? 'status-ok' : 'status-err' },
              ok ? `✓ Correct — ${item.answer}` : `✗ You picked ${opt}. Correct answer: ${item.answer}`,
            ),
          );

          if (await hasAI()) {
            const expBtn = h('button', {
              class: 'btn btn--secondary btn--sm',
              onclick: async () => {
                expBtn.disabled = true;
                expBtn.textContent = 'Explaining trap...';
                try {
                  const res = await explainAnswer({
                    question: item.text,
                    instructions: item.instructions,
                    correct: item.answer,
                    given: opt,
                    passage: item.passageText,
                  });
                  fb.append(
                    res.evidence ? h('p', { class: 'exp-ev' }, h('strong', {}, 'Evidence: '), `“${res.evidence}”`) : null,
                    res.why ? h('p', { class: 'exp-why' }, h('strong', {}, 'Why: '), res.why) : null,
                  );
                  expBtn.remove();
                } catch (err) {
                  expBtn.disabled = false;
                  expBtn.textContent = 'Explain trap';
                  toast(err.message, 'err');
                }
              },
            }, 'Explain trap with AI');
            fb.append(expBtn);
          }

          fb.append(h('div', { class: 'drill-next' },
            h('button', { class: 'btn btn--primary', onclick: () => { idx++; draw(); } }, 'Next statement →'),
          ));
        },
      }, opt),
    );

    container.append(
      h('div', { class: 'drill-card' },
        h('div', { class: 'drill-meta' },
          h('span', { class: 'badge badge--accent' }, item.type.toUpperCase()),
          h('span', { class: 'muted' }, `${item.partTitle} · Card ${(idx % pool.length) + 1} of ${pool.length}`),
          h('span', { class: 'mono' }, `Score: ${score}/${answered}`),
        ),
        h('p', { class: 'drill-stmt' }, item.text),
        h('div', { class: 'drill-opts' }, ...optBtns),
        fb,
        passToggle,
      ),
    );
  };
  draw();
}

// ---- 2. Skimming & Scanning Drill ---------------------------------------
export async function renderScanningDrill(container) {
  const tests = await db.all('tests');
  const labelledParts = [];
  for (const t of tests) {
    for (const p of t.parts || []) {
      const labelled = p.paragraphs.filter((pr) => pr.label && pr.text.length > 80);
      if (labelled.length >= 4) labelledParts.push({ testTitle: t.title, part: p, labelled });
    }
  }

  container.innerHTML = '';
  if (!labelledParts.length) {
    container.append(h('div', { class: 'empty-card' },
      h('h3', {}, 'Need a passage with labelled paragraphs (A, B, C...)'),
      h('p', {}, 'Import a reading test with lettered paragraphs to run timed scanning drills.'),
    ));
    return;
  }

  let timerId = null;
  let score = 0;
  let rounds = 0;

  const startRound = () => {
    clearInterval(timerId);
    const pick = labelledParts[Math.floor(Math.random() * labelledParts.length)];
    const target = pick.labelled[Math.floor(Math.random() * pick.labelled.length)];
    // Extract 2–3 distinctive long words from target paragraph as scanning clue
    const words = [...new Set(target.text.match(/\b[A-Za-z]{7,}\b/g) || [])];
    const clues = words.sort(() => Math.random() - 0.5).slice(0, 3);
    let left = 30;
    let locked = false;

    container.innerHTML = '';
    const timerEl = h('span', { class: 'exam-timer' }, fmtTime(left));
    const fb = h('div', { class: 'drill-fb' });

    const finishRound = (pickedLabel) => {
      if (locked) return;
      locked = true;
      clearInterval(timerId);
      rounds++;
      const ok = pickedLabel === target.label;
      if (ok) score++;
      fb.innerHTML = '';
      fb.append(
        h('p', { class: ok ? 'status-ok' : 'status-err' },
          pickedLabel
            ? (ok ? `✓ Found in Paragraph ${target.label} with ${left}s left!` : `✗ You picked ${pickedLabel}. The keywords are in Paragraph ${target.label}.`)
            : `Time's up! The keywords were in Paragraph ${target.label}.`,
        ),
        h('button', { class: 'btn btn--primary', onclick: startRound }, 'Next scanning round →'),
      );
      // Highlight the target paragraph
      container.querySelectorAll('.scan-para').forEach((el) => {
        if (el.dataset.label === target.label) el.classList.add('is-evidence');
      });
    };

    timerId = setInterval(() => {
      left--;
      timerEl.textContent = fmtTime(left);
      if (left <= 0) finishRound(null);
    }, 1000);

    container.append(
      h('div', { class: 'drill-card' },
        h('div', { class: 'drill-meta' },
          h('span', { class: 'badge badge--accent' }, '30-Second Scan'),
          h('span', { class: 'muted' }, pick.part.title),
          timerEl,
          h('span', { class: 'mono' }, `Score: ${score}/${rounds}`),
        ),
        h('p', { class: 'drill-stmt' },
          'Find which paragraph mentions: ',
          ...clues.map((c) => h('span', { class: 'badge badge--warn', style: 'margin-right:6px' }, c)),
        ),
        h('div', { class: 'drill-opts' }, pick.labelled.map((pr) =>
          h('button', { class: 'btn btn--secondary btn--sm', onclick: () => finishRound(pr.label) }, `Paragraph ${pr.label}`),
        )),
        fb,
        h('div', { class: 'scan-sheet' }, pick.labelled.map((pr) =>
          h('p', { class: 'scan-para', dataset: { label: pr.label } },
            h('strong', { class: 'para-label' }, pr.label),
            pr.text,
          ),
        )),
      ),
    );
  };

  startRound();
  return () => clearInterval(timerId);
}

// ---- 3. Mistake Journal -------------------------------------------------
export async function renderMistakeJournal(container, onOpenTest) {
  const all = (await db.all('mistakes')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  container.innerHTML = '';

  const openList = all.filter((m) => !m.resolved);
  const resolvedList = all.filter((m) => m.resolved);

  if (!all.length) {
    container.append(h('div', { class: 'empty-card' },
      h('h3', {}, 'Your Mistake Journal is empty'),
      h('p', {}, 'Whenever you finish a reading test, any wrong answers are automatically logged here so you can review and fix weak patterns.'),
    ));
    return;
  }

  const header = h('div', { class: 'section-bar' },
    h('div', {},
      h('strong', {}, `${openList.length} active mistakes`),
      h('span', { class: 'muted', style: 'margin-left:10px' }, `${resolvedList.length} mastered`),
    ),
  );

  const list = h('div', { class: 'mistake-list' });
  for (const m of all) {
    list.append(
      h('div', { class: `mistake-row ${m.resolved ? 'is-resolved' : ''}` },
        h('div', { class: 'mistake-row__top' },
          h('span', { class: 'badge' }, `Q${m.num} · ${m.type.toUpperCase()}`),
          h('span', { class: 'muted' }, `${m.testTitle} · Part ${m.part}`),
          h('div', { class: 'mistake-row__actions' },
            h('button', {
              class: 'btn btn--secondary btn--sm',
              onclick: async () => {
                m.resolved = !m.resolved;
                await db.put('mistakes', m);
                renderMistakeJournal(container, onOpenTest);
              },
            }, m.resolved ? 'Mark unresolved' : 'Mark mastered ✓'),
            onOpenTest
              ? h('button', { class: 'btn btn--secondary btn--sm', onclick: () => onOpenTest(m.testId) }, 'Open test')
              : null,
          ),
        ),
        h('p', { class: 'mistake-row__q' }, m.text),
        h('div', { class: 'mistake-row__ans' },
          h('span', { class: 'status-err' }, `Your answer: ${m.given}`),
          h('span', { class: 'status-ok' }, `Correct: ${m.expected}`),
        ),
      ),
    );
  }
  container.append(header, list);
}

// ---- 4. Vocabulary Trainer (SRS: Flashcards / Gap-Fill / Type) ----------
export function renderVocabTrainer(container, cards, onDone) {
  let mode = 'flashcard'; // flashcard | gap | type
  const queue = getDueCards(cards).length ? [...getDueCards(cards)] : [...cards];
  let idx = 0;

  const draw = () => {
    container.innerHTML = '';
    if (!queue.length || idx >= queue.length) {
      container.append(
        h('div', { class: 'empty-card' },
          h('h3', {}, 'Review session complete!'),
          h('p', {}, `You reviewed ${idx} card(s). Next reviews are scheduled with SM-2 spaced repetition.`),
          h('button', { class: 'btn btn--primary', onclick: onDone }, 'Back to Vocabulary Library'),
        ),
      );
      return;
    }

    const card = queue[idx];
    const modeBar = h('div', { class: 'seg-bar' },
      ['flashcard', 'gap', 'type'].map((m) =>
        h('button', {
          class: `seg-btn ${mode === m ? 'is-active' : ''}`,
          onclick: () => { mode = m; draw(); },
        }, m === 'flashcard' ? 'Flashcards' : m === 'gap' ? 'Context Gap-Fill' : 'Type the Word'),
      ),
      h('span', { class: 'muted', style: 'margin-left:auto' }, `Card ${idx + 1} / ${queue.length}`),
      h('button', { class: 'btn btn--secondary btn--sm', onclick: onDone }, 'Exit'),
    );

    const answerArea = h('div', { class: 'srs-back', style: 'display:none' },
      card.context ? h('p', { class: 'srs-ctx' }, h('strong', {}, 'In context: '), card.context) : null,
      card.original?.length ? h('p', { class: 'muted' }, h('strong', {}, 'Original: '), card.original.map((o) => o.meaning).join(' · ')) : null,
      card.sentence ? h('p', { class: 'srs-sent' }, `“${card.sentence}”`) : null,
      card.synonyms?.length ? h('div', { class: 'syn-row' }, card.synonyms.map((s) => h('span', { class: 'syn-chip' }, s))) : null,
      h('div', { class: 'srs-rate' },
        h('span', { class: 'muted' }, 'How well did you recall it?'),
        h('div', { class: 'srs-rate__btns' },
          [
            { q: 1, label: 'Again (1d)', cls: 'btn--err' },
            { q: 3, label: 'Hard', cls: 'btn--secondary' },
            { q: 4, label: 'Good', cls: 'btn--primary' },
            { q: 5, label: 'Easy', cls: 'btn--ok' },
          ].map((b) => h('button', {
            class: `btn btn--sm ${b.cls}`,
            onclick: async () => { await reviewCard(card, b.q); idx++; draw(); },
          }, b.label)),
        ),
      ),
    );

    const front = h('div', { class: 'srs-front' });
    if (mode === 'flashcard') {
      front.append(
        h('div', { class: 'srs-word-row' },
          h('h2', { class: 'srs-word' }, card.word),
          h('button', { class: 'pop-icon-btn', onclick: () => speak(card.word) }, '🔊'),
        ),
        h('div', { class: 'pop-meta' },
          card.pos ? h('span', { class: 'badge' }, card.pos) : null,
          card.ipa ? h('span', { class: 'pop-ipa' }, card.ipa) : null,
          card.cefr ? h('span', { class: 'badge badge--accent' }, card.cefr) : null,
        ),
        h('button', {
          class: 'btn btn--primary',
          onclick: (e) => { answerArea.style.display = ''; e.currentTarget.remove(); },
        }, 'Show meaning & examples'),
      );
    } else if (mode === 'gap') {
      const masked = card.sentence
        ? card.sentence.replace(new RegExp(`\\b${card.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), '________')
        : `Context: ${card.context || card.original?.[0]?.meaning || ''}`;
      const inp = h('input', { type: 'text', class: 'input', placeholder: 'Type the missing word...' });
      const checkMsg = h('div', { class: 'drill-fb' });
      const check = () => {
        const ok = norm(inp.value) === norm(card.word) || norm(inp.value) === norm(card.base);
        checkMsg.innerHTML = '';
        checkMsg.append(h('p', { class: ok ? 'status-ok' : 'status-err' }, ok ? `✓ Exact match: ${card.word}` : `✗ Answer: ${card.word}`));
        answerArea.style.display = '';
      };
      front.append(
        h('p', { class: 'srs-sent' }, `“${masked}”`),
        card.context ? h('p', { class: 'muted' }, `Hint: ${card.context}`) : null,
        h('div', { class: 'inline-form' }, inp, h('button', { class: 'btn btn--primary', onclick: check }, 'Check')),
        checkMsg,
      );
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') check(); });
    } else {
      const inp = h('input', { type: 'text', class: 'input', placeholder: 'Type the English word...' });
      const checkMsg = h('div', { class: 'drill-fb' });
      const check = () => {
        const ok = norm(inp.value) === norm(card.word) || norm(inp.value) === norm(card.base);
        checkMsg.innerHTML = '';
        checkMsg.append(h('p', { class: ok ? 'status-ok' : 'status-err' }, ok ? `✓ Correct: ${card.word}` : `✗ Answer: ${card.word}`));
        answerArea.style.display = '';
      };
      front.append(
        h('p', { class: 'drill-stmt' }, card.context || card.original?.[0]?.meaning || 'Recall the word'),
        card.pos ? h('span', { class: 'badge' }, `${card.pos} · starts with "${card.word[0]}" (${card.word.length} letters)`) : null,
        h('div', { class: 'inline-form' }, inp, h('button', { class: 'btn btn--primary', onclick: check }, 'Check')),
        checkMsg,
      );
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') check(); });
    }

    container.append(modeBar, h('div', { class: 'srs-card' }, front, answerArea));
  };

  draw();
}
