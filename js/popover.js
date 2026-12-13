// Passage renderer + Smart Word & Sentence Popover (English-only).
// Double-click any word (or drag-select a phrase) to see:
//   - Strict Exam mode: Highlight (4 colours) + Note only (real CD-IELTS rules).
//   - Practice / Review mode: Original dictionary meaning + Meaning in this exact context
//     (powered by DeepSeek / Gemini / OpenRouter / Groq / OpenAI / Ollama, with instant local fallback)
//     + simple English rewrite + IELTS synonyms + Highlight + Note + Save to Vocabulary.
//   - Drag-select 5+ words to trigger "Explain this sentence" (clause-by-clause grammar breakdown).
import { h, lemma, toast } from './util.js';
import { dictionary, matchLocalContextSense, wordInContext, explainSentence, heuristicLevel, speak, hasAI } from './ai.js';
import { saveWordCard } from './vocab.js';

const HL_COLORS = [
  { id: 'yellow', label: 'Yellow', hex: '#fde047' },
  { id: 'green', label: 'Green', hex: '#86efac' },
  { id: 'blue', label: 'Blue', hex: '#93c5fd' },
  { id: 'pink', label: 'Pink', hex: '#fda4af' },
];

export function splitSentences(text) {
  const out = [];
  const re = /[^.!?]+(?:[.!?]+["”’)]*|\s*$)/g;
  let m;
  while ((m = re.exec(text))) {
    const s = m[0].trim();
    if (s) out.push(s);
  }
  return out.length ? out : [text];
}

export function renderPassage(container, part, state) {
  const {
    marks = { highlights: {}, notes: {} },
    savedSet = new Set(),
    lookedSet = new Set(),
    heatmap = false,
    cefrMap = null,
    evidenceText = '',
  } = state;

  container.innerHTML = '';
  const frag = document.createDocumentFragment();
  frag.append(h('h2', { class: 'passage-title' }, part.title));

  const evNorm = evidenceText ? evidenceText.toLowerCase().replace(/\s+/g, ' ').trim() : '';

  part.paragraphs.forEach((para, pIdx) => {
    if (para.heading) {
      frag.append(h('h3', { class: 'passage-subhead' }, para.text));
      return;
    }

    const pEl = h('p', { class: para.subtitle ? 'passage-para passage-subtitle' : 'passage-para', dataset: { pIdx } });
    if (para.label) pEl.append(h('span', { class: 'para-label' }, para.label));

    const sentences = splitSentences(para.text);
    let wCounter = 0;

    sentences.forEach((sentence, sIdx) => {
      const sNorm = sentence.toLowerCase().replace(/\s+/g, ' ').trim();
      const isEvidence = Boolean(
        evNorm &&
        (sNorm.includes(evNorm) || (sNorm.length >= 25 && evNorm.includes(sNorm.slice(0, 50)))),
      );
      const sSpan = h('span', {
        class: isEvidence ? 'p-sent is-evidence' : 'p-sent',
        dataset: { sIdx, sentence },
      });

      const tokens = sentence.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*|[^A-Za-z]+/g) || [sentence];
      for (const tok of tokens) {
        if (/^[A-Za-z]/.test(tok)) {
          const wId = `${part.part}-${pIdx}-${wCounter++}`;
          const lem = lemma(tok);
          const classes = ['w'];
          const hl = marks.highlights?.[wId];
          if (hl) classes.push(`hl-${hl}`);
          if (marks.notes?.[wId]) classes.push('has-note');
          if (savedSet.has(lem)) classes.push('is-saved');
          else if (lookedSet.has(lem)) classes.push('is-looked');

          if (heatmap) {
            const lvl = cefrMap?.[tok.toLowerCase()] || cefrMap?.[lem] || heuristicLevel(tok);
            if (lvl) classes.push(`cefr-${lvl.toLowerCase()}`);
          }

          const span = h('span', {
            class: classes.join(' '),
            dataset: { wid: wId, word: tok },
          }, tok);
          if (marks.notes?.[wId]) span.title = `Note: ${marks.notes[wId]}`;
          sSpan.append(span);
        } else {
          sSpan.append(document.createTextNode(tok));
        }
      }
      pEl.append(sSpan, document.createTextNode(' '));
    });

    frag.append(pEl);
  });

  container.append(frag);
}

// Highlight Paraphrase Map phrases DIRECTLY inside the passage with inline [Q1], [Q2] badges.
export function applyPassageParaphraseMap(passageEl, pairs = [], onPinClick) {
  if (!pairs?.length) return 0;
  const wordSpans = [...passageEl.querySelectorAll('.w')];
  if (!wordSpans.length) return 0;
  const normW = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const spanNorms = wordSpans.map((s) => normW(s.dataset.word || s.textContent));

  let matchedCount = 0;
  for (const pair of pairs) {
    const rawPhrase = pair.passagePhrase || '';
    const tokens = rawPhrase.split(/\s+/).map(normW).filter(Boolean);
    if (!tokens.length) continue;

    // 1) Exact contiguous word-sequence match
    let startIdx = -1;
    let matchLen = tokens.length;
    for (let i = 0; i <= spanNorms.length - tokens.length; i++) {
      let ok = true;
      for (let j = 0; j < tokens.length; j++) {
        if (spanNorms[i + j] !== tokens[j]) { ok = false; break; }
      }
      if (ok) { startIdx = i; break; }
    }

    // 2) Fallback: match first 3 significant tokens if punctuation/ellipsis split the phrase
    if (startIdx === -1 && tokens.length >= 3) {
      const sub = tokens.slice(0, 3);
      matchLen = sub.length;
      for (let i = 0; i <= spanNorms.length - sub.length; i++) {
        if (spanNorms[i] === sub[0] && spanNorms[i + 1] === sub[1] && spanNorms[i + 2] === sub[2]) {
          startIdx = i;
          break;
        }
      }
    }

    if (startIdx === -1) continue;
    matchedCount++;

    for (let k = startIdx; k < Math.min(wordSpans.length, startIdx + matchLen); k++) {
      wordSpans[k].classList.add('is-pmap');
      wordSpans[k].dataset.pmapQ = String(pair.qNum);
    }

    const firstSpan = wordSpans[startIdx];
    const pin = h('button', {
      type: 'button',
      class: 'pmap-pin',
      dataset: { q: pair.qNum },
      title: `Q${pair.qNum}: "${pair.questionPhrase}" ↔ "${pair.passagePhrase}"${pair.note ? ` — ${pair.note}` : ''}`,
      onclick: (e) => {
        e.stopPropagation();
        onPinClick?.(pair, pin);
      },
    }, `Q${pair.qNum}`);
    firstSpan.parentNode?.insertBefore(pin, firstSpan);
  }
  return matchedCount;
}

// Tokenise readable text inside the Questions panel so users can highlight, add notes,
// and look up meanings in questions, options, instructions, notes, and tables too.
export function tokenizeQuestionsPane(questionsEl, partNum, state = {}) {
  const {
    marks = { highlights: {}, notes: {} },
    savedSet = new Set(),
    lookedSet = new Set(),
  } = state;

  let counter = 0;
  const skipSelector = 'input, select, option, textarea, button, .q-num, .q-corr-tag, .q-review-bar, .badge, .q-opt__key, .q-optbox__key, .w';
  const targets = questionsEl.querySelectorAll(
    '.q-text, .q-group__instr, .q-optbox__list li, .q-summary__p, .q-summary__title, .q-summary__head, .q-bullets li, .q-table td, .q-opt > span',
  );

  for (const el of targets) {
    // Collect direct/descendant text nodes not inside interactive/skipped elements
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !/[A-Za-z]/.test(node.nodeValue)) continue;
      if (node.parentElement?.closest(skipSelector)) continue;
      textNodes.push(node);
    }

    for (const tn of textNodes) {
      const tokens = tn.nodeValue.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*|[^A-Za-z]+/g);
      if (!tokens) continue;
      const frag = document.createDocumentFragment();
      for (const tok of tokens) {
        if (/^[A-Za-z]/.test(tok)) {
          const wId = `q-${partNum}-${counter++}`;
          const lem = lemma(tok);
          const classes = ['w'];
          const hl = marks.highlights?.[wId];
          if (hl) classes.push(`hl-${hl}`);
          if (marks.notes?.[wId]) classes.push('has-note');
          if (savedSet.has(lem)) classes.push('is-saved');
          else if (lookedSet.has(lem)) classes.push('is-looked');

          const span = h('span', { class: classes.join(' '), dataset: { wid: wId, word: tok } }, tok);
          if (marks.notes?.[wId]) span.title = `Note: ${marks.notes[wId]}`;
          frag.append(span);
        } else {
          frag.append(document.createTextNode(tok));
        }
      }
      tn.replaceWith(frag);
    }
  }
}

export class WordPopover {
  constructor(rootEls, options) {
    this.roots = Array.isArray(rootEls) ? rootEls.filter(Boolean) : [rootEls].filter(Boolean);
    this.opts = options;
    this.el = null;

    this._contains = (node) => this.roots.some((r) => r.contains(node));

    this._onDblClick = (e) => {
      if (e.target.closest('input, textarea, select, button')) return;
      const w = e.target.closest('.w');
      if (!w || !this._contains(w)) return;
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      const sentEl = w.closest('.p-sent, .q-text, .q-opt, .q-summary__p, .q-bullets li, td, .q-group__instr');
      const sentence = sentEl?.dataset?.sentence || sentEl?.textContent?.replace(/\s+/g, ' ').trim() || w.dataset.word;
      this.openForWords([w], w.dataset.word, sentence, w.getBoundingClientRect());
    };

    this._onMouseUp = (e) => {
      if (e.target.closest('input, textarea, select, button')) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) return;
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text || text.length < 2) return;
      const range = sel.getRangeAt(0);
      const container = this.roots.find((r) => r.contains(range.commonAncestorContainer));
      if (!container) return;
      const wordCount = text.split(/\s+/).length;
      if (wordCount === 1) return;

      const wordEls = [...container.querySelectorAll('.w')].filter((w) => range.intersectsNode(w));
      if (!wordEls.length) return;
      const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
      const sentEl = startEl?.closest('.p-sent, .q-text, .q-opt, .q-summary__p, .q-bullets li, td, .q-group__instr');
      const sentence = sentEl?.dataset?.sentence || sentEl?.textContent?.replace(/\s+/g, ' ').trim() || text;
      const rect = range.getBoundingClientRect();

      if (wordCount >= 5) this.openForSentence(wordEls, text, rect);
      else this.openForWords(wordEls, text, sentence, rect);
    };

    this._onDocDown = (e) => {
      if (this.el && !this.el.contains(e.target) && !e.target.closest('.w')) this.close();
    };
    this._onKey = (e) => { if (e.key === 'Escape') this.close(); };

    for (const r of this.roots) {
      r.addEventListener('dblclick', this._onDblClick);
      r.addEventListener('mouseup', this._onMouseUp);
    }
    document.addEventListener('mousedown', this._onDocDown);
    document.addEventListener('keydown', this._onKey);
  }

  destroy() {
    this.close();
    for (const r of this.roots) {
      r.removeEventListener('dblclick', this._onDblClick);
      r.removeEventListener('mouseup', this._onMouseUp);
    }
    document.removeEventListener('mousedown', this._onDocDown);
    document.removeEventListener('keydown', this._onKey);
  }

  close() {
    if (this.el) { this.el.remove(); this.el = null; }
  }

  _mount(rect, content, compact = false) {
    this.close();
    const pop = h('div', {
      class: compact ? 'word-pop word-pop--compact' : 'word-pop',
      role: 'dialog',
      'aria-label': 'Word tools',
    }, content);
    document.body.append(pop);
    this.el = pop;
    this._position(rect);
  }

  _position(rect, preferCenter = false) {
    if (!this.el) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const topMargin = 64;
    const botMargin = 16;

    // Reset maxHeight before measuring natural height
    this.el.style.maxHeight = `${Math.max(220, vh - topMargin - botMargin)}px`;
    const pr = this.el.getBoundingClientRect();

    let left = rect.left + rect.width / 2 - pr.width / 2;
    left = Math.max(12, Math.min(vw - pr.width - 12, left));

    let top;
    if (preferCenter || pr.height > vh * 0.55) {
      // Tall popovers (e.g. Sentence Breakdown / Expanded Meaning): fit comfortably inside viewport
      top = Math.max(topMargin, Math.round((vh - pr.height) / 2));
    } else {
      // Compact toolbars: prefer ABOVE the selected text so answer buttons below stay clear
      top = rect.top - pr.height - 8;
      if (top < topMargin) {
        top = rect.bottom + 8;
      }
    }

    // Never allow bottom edge to overflow past the viewport
    if (top + pr.height > vh - botMargin) {
      top = Math.max(topMargin, vh - pr.height - botMargin);
    }

    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
    this.el.style.maxHeight = `${Math.max(200, vh - top - botMargin)}px`;
  }

  _highlightBar(wordEls) {
    const marks = this.opts.getMarks();
    const wids = wordEls.map((w) => w.dataset.wid).filter(Boolean);
    const currentHl = wids.length ? marks.highlights?.[wids[0]] : null;

    const applyHl = (color) => {
      for (const wid of wids) {
        if (!color) delete marks.highlights[wid];
        else marks.highlights[wid] = color;
      }
      for (const w of wordEls) {
        HL_COLORS.forEach((c) => w.classList.remove(`hl-${c.id}`));
        if (color) w.classList.add(`hl-${color}`);
      }
      this.opts.onMarksChange(marks);
    };

    return h('div', { class: 'pop-tools' },
      h('div', { class: 'hl-swatches', title: 'Highlight' },
        ...HL_COLORS.map((c) => h('button', {
          class: `hl-dot ${currentHl === c.id ? 'is-active' : ''}`,
          style: `background:${c.hex}`,
          'aria-label': `Highlight ${c.label}`,
          onclick: () => applyHl(currentHl === c.id ? null : c.id),
        })),
        currentHl ? h('button', { class: 'hl-clear', onclick: () => applyHl(null), title: 'Remove highlight' }, '×') : null,
      ),
      h('button', {
        class: 'pop-chip',
        onclick: () => this._toggleNoteEditor(wordEls),
      }, marks.notes?.[wids[0]] ? 'Edit note' : '+ Note'),
    );
  }

  _toggleNoteEditor(wordEls) {
    if (!this.el) return;
    const existing = this.el.querySelector('.pop-note-box');
    if (existing) { existing.remove(); return; }
    const marks = this.opts.getMarks();
    const wid = wordEls[0]?.dataset.wid;
    if (!wid) return;

    const input = h('textarea', {
      class: 'pop-note-input',
      rows: 2,
      placeholder: 'Add a margin note for this word or phrase...',
    }, marks.notes?.[wid] || '');

    const box = h('div', { class: 'pop-note-box' },
      input,
      h('div', { class: 'pop-note-actions' },
        h('button', {
          class: 'btn btn--primary btn--sm',
          onclick: () => {
            const val = input.value.trim();
            if (val) {
              marks.notes[wid] = val;
              marks.noteWords = marks.noteWords || {};
              marks.noteWords[wid] = wordEls.map((w) => w.dataset.word).join(' ');
              wordEls[0].classList.add('has-note');
              wordEls[0].title = `Note: ${val}`;
            } else {
              delete marks.notes[wid];
              if (marks.noteWords) delete marks.noteWords[wid];
              wordEls[0].classList.remove('has-note');
              wordEls[0].removeAttribute('title');
            }
            this.opts.onMarksChange(marks);
            box.remove();
            toast(val ? 'Note saved' : 'Note removed', 'ok', 1800);
          },
        }, 'Save note'),
      ),
    );
    this.el.append(box);
    input.focus();
  }

  openForWords(wordEls, word, sentence, rect) {
    const isStrict = this.opts.mode === 'strict';

    if (isStrict) {
      // Compact 1-row toolbar above the selection (no bulky locked-message box covering questions below)
      const strictBar = h('div', { class: 'pop-quick' },
        this._highlightBar(wordEls),
        h('button', { class: 'pop-close', onclick: () => this.close(), 'aria-label': 'Close' }, '×'),
      );
      this._mount(rect, strictBar, true);
      return;
    }

    // Practice / Review mode: compact 1-row Highlight + Note + "Meaning" toolbar above the selection
    const compactBar = h('div', { class: 'pop-quick' },
      this._highlightBar(wordEls),
      h('button', {
        class: 'btn btn--primary btn--sm',
        onclick: () => this.expandMeaning(wordEls, word, sentence, rect),
      }, 'Meaning'),
      h('button', { class: 'pop-close', onclick: () => this.close(), 'aria-label': 'Close' }, '×'),
    );
    this._mount(rect, compactBar, true);
  }

  async expandMeaning(wordEls, word, sentence, rect) {
    this.opts.onWordLooked?.(lemma(word));
    wordEls.forEach((w) => w.classList.add('is-looked'));

    const stateData = {
      word,
      base: word.toLowerCase(),
      pos: '',
      ipa: '',
      cefr: '',
      original: [],
      context: '',
      simple: '',
      synonyms: [],
      phrase: '',
      sentence,
      provider: '',
    };

    const metaEl = h('div', { class: 'pop-meta' });
    const origEl = h('div', { class: 'pop-section' },
      h('div', { class: 'pop-label' }, 'Original meaning'),
      h('div', { class: 'pop-loading' }, 'Looking up dictionary...'),
    );
    const ctxEl = h('div', { class: 'pop-section pop-ctx' },
      h('div', { class: 'pop-label' }, 'Meaning in this exact context'),
      h('div', { class: 'pop-loading' }, 'Analysing exact sentence...'),
    );
    const synEl = h('div', { class: 'pop-syns' });

    const saveBtn = h('button', {
      class: 'btn btn--primary btn--sm',
      onclick: async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';
        const part = this.opts.getPart();
        await saveWordCard({
          ...stateData,
          testId: this.opts.test.id,
          testTitle: this.opts.test.title,
          part: part.part,
          topic: this.opts.test.tags?.[0] || part.title.split(':')[0].slice(0, 28),
        });
        saveBtn.textContent = 'Saved ✓';
        saveBtn.className = 'btn btn--ok btn--sm';
        wordEls.forEach((w) => w.classList.add('is-saved'));
        this.opts.onWordSaved?.(lemma(stateData.base || word));
        toast(`Saved "${word}" to Vocabulary Library`, 'ok', 2200);
      },
    }, 'Save to Vocabulary');

    const root = h('div', { class: 'pop-body' },
      h('div', { class: 'pop-head' },
        h('div', { class: 'pop-word-row' },
          h('strong', { class: 'pop-word' }, word),
          h('button', { class: 'pop-icon-btn', title: 'Pronounce', 'aria-label': 'Pronounce', onclick: () => speak(word) }, '🔊'),
        ),
        h('button', { class: 'pop-close', onclick: () => this.close(), 'aria-label': 'Close' }, '×'),
      ),
      metaEl,
      origEl,
      ctxEl,
      synEl,
      h('div', { class: 'pop-foot' },
        this._highlightBar(wordEls),
        saveBtn,
      ),
    );

    this._mount(rect, root);

    const aiAvailable = await hasAI();

    // 1) Instant free dictionary lookup (with automatic lemmatization)
    dictionary(word.split(/\s+/)[0]).then((d) => {
      if (!this.el) return;
      if (d?.ipa && !stateData.ipa) stateData.ipa = d.ipa;
      if (!stateData.original.length && d?.meanings?.length) {
        stateData.original = d.meanings.flatMap((m) =>
          m.defs.slice(0, 1).map((meaning) => ({ pos: m.pos, meaning })),
        ).slice(0, 3);
      }
      if (!stateData.original.length || d?.meanings?.length) {
        this._renderOriginal(origEl, stateData.original);
      }
      if (!stateData.synonyms.length && d?.synonyms?.length) {
        stateData.synonyms = d.synonyms.slice(0, 5);
        this._renderSyns(synEl, stateData.synonyms);
      }
      // If no AI key is set yet, show the best local context-matched sense!
      if (!aiAvailable && !stateData.context) {
        const localSense = d ? matchLocalContextSense(d, sentence) : '';
        stateData.context = localSense;
        ctxEl.innerHTML = '';
        ctxEl.append(
          h('div', { class: 'pop-label' }, 'Closest meaning for this sentence (Dictionary)'),
          localSense
            ? h('p', { class: 'pop-ctx-text' }, localSense)
            : h('p', { class: 'pop-muted' }, 'No exact dictionary match found.'),
          h('p', { class: 'pop-hint' }, 'Add a DeepSeek, Gemini, OpenRouter, Groq, OpenAI, or Ollama key in AI & Settings for exact-context rewrites.'),
        );
      }
      this._renderMeta(metaEl, stateData);
    });

    // 2) Multi-AI exact-context meaning (DeepSeek / Gemini / OpenRouter / Groq / OpenAI / Ollama)
    if (aiAvailable) {
      try {
        const ai = await wordInContext(word, sentence);
        if (!this.el) return;
        Object.assign(stateData, {
          base: ai.base || stateData.base,
          pos: ai.pos || stateData.pos,
          ipa: ai.ipa || stateData.ipa,
          cefr: ai.cefr || '',
          original: ai.original?.length ? ai.original : stateData.original,
          context: ai.context || '',
          simple: ai.simple || '',
          synonyms: ai.synonyms?.length ? ai.synonyms : stateData.synonyms,
          phrase: ai.phrase || '',
          provider: ai.provider || '',
        });
        this._renderMeta(metaEl, stateData);
        this._renderOriginal(origEl, stateData.original);
        this._renderContext(ctxEl, stateData);
        this._renderSyns(synEl, stateData.synonyms);
        this._position(rect);
      } catch (err) {
        if (!this.el) return;
        ctxEl.innerHTML = '';
        ctxEl.append(
          h('div', { class: 'pop-label' }, 'Meaning in this exact context'),
          h('p', { class: 'pop-err' }, `AI error: ${err.message}. Check your provider key in Settings.`),
        );
      }
    }
  }

  _renderMeta(el, d) {
    el.innerHTML = '';
    if (d.pos) el.append(h('span', { class: 'badge' }, d.pos));
    if (d.ipa) el.append(h('span', { class: 'pop-ipa' }, d.ipa));
    if (d.cefr) el.append(h('span', { class: `badge badge--cefr cefr-${d.cefr.toLowerCase()}` }, d.cefr));
    if (d.phrase) el.append(h('span', { class: 'badge badge--accent' }, `Phrase: ${d.phrase}`));
  }

  _renderOriginal(el, list) {
    el.innerHTML = '';
    el.append(h('div', { class: 'pop-label' }, 'Original meaning'));
    if (!list?.length) {
      el.append(h('p', { class: 'pop-muted' }, 'No general dictionary entry found.'));
      return;
    }
    const ol = h('ol', { class: 'pop-list' });
    for (const item of list.slice(0, 3)) {
      ol.append(h('li', {}, item.pos ? h('em', { class: 'pop-pos' }, `${item.pos} `) : null, item.meaning));
    }
    el.append(ol);
  }

  _renderContext(el, d) {
    el.innerHTML = '';
    el.append(
      h('div', { class: 'pop-label-row' },
        h('span', { class: 'pop-label' }, 'Meaning in this exact context'),
        d.provider ? h('span', { class: 'pop-provider' }, d.provider) : null,
      ),
      h('p', { class: 'pop-ctx-text' }, d.context),
      d.simple ? h('p', { class: 'pop-simple' }, h('strong', {}, 'In simple words: '), d.simple) : null,
    );
  }

  _renderSyns(el, syns) {
    el.innerHTML = '';
    if (!syns?.length) return;
    el.append(
      h('div', { class: 'pop-label' }, 'IELTS synonyms / paraphrases'),
      h('div', { class: 'syn-row' }, syns.map((s) => h('span', { class: 'syn-chip' }, s))),
    );
  }

  async openForSentence(wordEls, text, rect) {
    const isStrict = this.opts.mode === 'strict';
    if (isStrict) {
      const strictBar = h('div', { class: 'pop-quick' },
        this._highlightBar(wordEls),
        h('button', { class: 'pop-close', onclick: () => this.close(), 'aria-label': 'Close' }, '×'),
      );
      this._mount(rect, strictBar, true);
      return;
    }
    const resultBox = h('div', { class: 'pop-sent-result' });
    const explainBtn = !isStrict
      ? h('button', {
          class: 'btn btn--primary btn--sm',
          onclick: async () => {
            if (!(await hasAI())) {
              toast('Configure an AI provider (DeepSeek, Gemini, OpenRouter, Groq, etc.) in Settings first', 'warn', 3500);
              return;
            }
            explainBtn.disabled = true;
            explainBtn.textContent = 'Breaking down...';
            try {
              const ex = await explainSentence(text);
              resultBox.innerHTML = '';
              resultBox.append(
                h('div', { class: 'pop-section pop-ctx' },
                  h('div', { class: 'pop-label-row' },
                    h('span', { class: 'pop-label' }, 'Simple English'),
                    ex.provider ? h('span', { class: 'pop-provider' }, ex.provider) : null,
                  ),
                  h('p', { class: 'pop-ctx-text' }, ex.simple),
                ),
                h('div', { class: 'pop-section' },
                  h('div', { class: 'pop-label' }, 'Clause-by-clause breakdown'),
                  h('ul', { class: 'sent-parts' }, (ex.parts || []).map((p) =>
                    h('li', {},
                      h('span', { class: 'badge' }, p.role), ' ',
                      h('strong', {}, `“${p.text}”`), ' → ', p.meaning,
                    ),
                  )),
                ),
                ex.grammar ? h('p', { class: 'pop-simple' }, h('strong', {}, 'Grammar point: '), ex.grammar) : null,
              );
              explainBtn.remove();
              this._position(rect, true);
            } catch (err) {
              explainBtn.disabled = false;
              explainBtn.textContent = 'Explain this sentence';
              toast(err.message, 'err');
            }
          },
        }, 'Explain this sentence')
      : null;

    const root = h('div', { class: 'pop-body pop-body--wide' },
      h('div', { class: 'pop-head' },
        h('strong', { class: 'pop-word' }, 'Selected sentence'),
        h('button', { class: 'pop-close', onclick: () => this.close(), 'aria-label': 'Close' }, '×'),
      ),
      h('p', { class: 'pop-quote' }, `“${text.length > 220 ? text.slice(0, 220) + '…' : text}”`),
      resultBox,
      h('div', { class: 'pop-foot' }, this._highlightBar(wordEls), explainBtn),
    );
    this._mount(rect, root);
  }
}
