// Reusable ExamShell + IELTS Reading Exam Room (Strict Exam, Practice, and Review modes).
// Includes synchronous fullscreen gate, anti-leave guard, notes drawer, progress counter,
// CEFR heatmap, and full-passage Paraphrase Map in Review mode.
import { db, getSettings, setSetting } from './db.js';
import { h, fmtTime, toast, modal, uid, dayKey, lemma } from './util.js';
import { fmtBand } from './band.js';
import { renderPassage, applyPassageParaphraseMap, tokenizeQuestionsPane, WordPopover } from './popover.js';
import { gradeAttempt, recordMistakes, TYPE_LABELS } from './review.js';
import { explainAnswer, generatePassageParaphrases, tagDifficulty, hasAI } from './ai.js';
import { getAllVocab } from './vocab.js';
import { normalizeOption } from './parser.js';

export class ExamSession {
  constructor(mountEl, { test, mode = 'strict', partOnly = null, attempt = null, onExit }) {
    this.mountEl = mountEl;
    this.test = test;
    this.mode = mode; // 'strict' | 'practice' | 'review'
    this.partOnly = partOnly;
    this.onExit = onExit;

    this.parts = partOnly ? test.parts.filter((p) => p.part === partOnly) : test.parts;
    this.currentPartIdx = 0;

    const defaultDuration = (partOnly || this.parts.length === 1) ? 20 * 60 : 60 * 60;
    this.attempt = attempt || {
      id: uid('att_'),
      testId: test.id,
      testTitle: test.title,
      mode,
      partOnly,
      partCount: this.parts.length,
      startedAt: Date.now(),
      finishedAt: null,
      day: dayKey(),
      durationSec: defaultDuration,
      remainingSec: defaultDuration,
      responses: {},
      flagged: [],
      violations: [],
      timePerPart: {},
      graded: null,
    };

    this.paused = false;
    this.heatmap = false;
    this.cefrCache = {};
    this.evidenceText = '';
    this.paraphraseMap = {};
    this.paraphraseMapVisible = false;
    this.activeParaphrase = null;
    this.marks = { id: test.id, highlights: {}, notes: {}, noteWords: {} };
    this.savedSet = new Set();
    this.lookedSet = new Set();
    this.settings = null;
    this.popover = null;
    this.timerId = null;
    this.autosaveId = null;
    this.alert10 = false;
    this.alert5 = false;
    this.guardActive = false;
    this.violationOpen = false;
    this.submitting = false;
    this.notesOpen = false;
  }

  async start() {
    this.settings = await getSettings();
    const savedMarks = await db.get('marks', this.test.id);
    if (savedMarks) this.marks = { highlights: {}, notes: {}, noteWords: {}, ...savedMarks };
    const vocab = await getAllVocab();
    this.savedSet = new Set(vocab.map((v) => lemma(v.base || v.word)));

    this.renderShell();
    this.renderCurrentPart();
    this.renderNavBar();
    this.applyExamVisuals();

    this._onKeyShortcut = (e) => {
      if (e.altKey && ['1', '2', '3'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < this.parts.length) { e.preventDefault(); this.switchPart(idx); }
      }
    };
    window.addEventListener('keydown', this._onKeyShortcut);

    if (this.mode !== 'review') {
      if (this.mode === 'strict') {
        // Show crisp pre-exam fullscreen gate so requestFullscreen() runs synchronously on click!
        this.showStrictReadyGate();
      } else {
        this.startTimer();
        this.autosaveId = setInterval(() => this.saveDraft(), 5000);
      }
    }
  }

  showStrictReadyGate() {
    const maxV = this.settings.maxViolations || 3;
    const gate = h('div', { class: 'strict-gate', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'strict-gate__card' },
        h('span', { class: 'badge badge--danger' }, 'Strict Exam Mode'),
        h('h2', {}, this.test.title),
        h('ul', { class: 'strict-rules' },
          h('li', {}, `Timer: ${fmtTime(this.attempt.remainingSec)} countdown with 10-minute and 5-minute alerts.`),
          h('li', {}, `Fullscreen required: leaving fullscreen or switching tabs logs a warning (auto-submits after ${maxV}).`),
          h('li', {}, 'Meanings & AI context are locked during the exam. Highlight & Note remain available.'),
          h('li', {}, 'All answers autosave every 5 seconds. Smart Review & AI Evidence unlock on submit.'),
        ),
        h('div', { class: 'btn-row' },
          h('button', {
            class: 'btn btn--primary',
            onclick: () => {
              // Synchronous user-gesture call so browsers NEVER block fullscreen
              if (!document.fullscreenElement) {
                document.documentElement.requestFullscreen?.().catch(() => {
                  toast('Fullscreen was blocked by browser settings — anti-tab guard is still active.', 'warn', 4000);
                });
              }
              gate.remove();
              this.activateStrictGuard();
              this.startTimer();
              this.autosaveId = setInterval(() => this.saveDraft(), 5000);
            },
          }, 'Enter Fullscreen & Begin Exam'),
          h('button', {
            class: 'btn btn--secondary',
            onclick: () => { gate.remove(); this.exitRoom(); },
          }, 'Cancel'),
        ),
      ),
    );
    this.mountEl.append(gate);
  }

  destroy() {
    clearInterval(this.timerId);
    clearInterval(this.autosaveId);
    this.popover?.destroy();
    this.teardownStrictGuard();
    this.teardownResizer();
    if (this._onKeyShortcut) window.removeEventListener('keydown', this._onKeyShortcut);
    document.body.classList.remove('in-exam', 'exam-dark', 'exam-yellow');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  async saveDraft() {
    if (this.mode === 'review' || this.submitting) return;
    await db.put('attempts', this.attempt);
  }

  // ---- Strict Exam Mode: Fullscreen & Anti-Leave Guard -------------------
  activateStrictGuard() {
    this.guardActive = true;
    this._onFs = () => {
      if (this.guardActive && !document.fullscreenElement) this.handleViolation('Exited fullscreen mode');
    };
    this._onVis = () => {
      if (this.guardActive && document.hidden) this.handleViolation('Switched browser tab');
    };
    this._onBlur = () => {
      if (this.guardActive && !document.hidden) this.handleViolation('Left exam window');
    };
    this._onBeforeUnload = (e) => {
      if (this.guardActive) { e.preventDefault(); e.returnValue = ''; }
    };
    this._onContext = (e) => { if (this.mode === 'strict') e.preventDefault(); };
    this._onCopy = (e) => {
      if (this.mode === 'strict') {
        e.preventDefault();
        toast('Copy/paste is disabled in Strict Exam mode', 'warn', 2000);
      }
    };

    document.addEventListener('fullscreenchange', this._onFs);
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('beforeunload', this._onBeforeUnload);
    this.mountEl.addEventListener('contextmenu', this._onContext);
    this.mountEl.addEventListener('copy', this._onCopy);
    this.mountEl.addEventListener('paste', this._onCopy);
  }

  teardownStrictGuard() {
    this.guardActive = false;
    if (this._onFs) document.removeEventListener('fullscreenchange', this._onFs);
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    if (this._onBlur) window.removeEventListener('blur', this._onBlur);
    if (this._onBeforeUnload) window.removeEventListener('beforeunload', this._onBeforeUnload);
    if (this._onContext) this.mountEl.removeEventListener('contextmenu', this._onContext);
    if (this._onCopy) {
      this.mountEl.removeEventListener('copy', this._onCopy);
      this.mountEl.removeEventListener('paste', this._onCopy);
    }
  }

  async handleViolation(reason) {
    if (this.violationOpen || this.submitting || !this.guardActive) return;
    this.violationOpen = true;
    this.attempt.violations.push({ at: Date.now(), reason });
    await this.saveDraft();
    this.updateViolationBadge();

    const maxV = this.settings.maxViolations || 3;
    const count = this.attempt.violations.length;

    if (count >= maxV) {
      this.violationOpen = false;
      toast(`Reached ${maxV} exam warnings. Submitting test automatically.`, 'err', 5000);
      await this.submitTest(true);
      return;
    }

    await modal({
      title: `Exam Warning (${count} / ${maxV})`,
      body: `<p><strong>${reason}.</strong></p><p>In Strict Exam mode you must stay in fullscreen on this screen. After <strong>${maxV}</strong> warnings your test will submit automatically.</p>`,
      buttons: [{ label: 'Return to fullscreen', value: true, primary: true }],
      dismissable: false,
      tone: 'modal-back--danger',
    });

    this.violationOpen = false;
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }

  // ---- Timer -------------------------------------------------------------
  startTimer() {
    clearInterval(this.timerId);
    this.timerId = setInterval(() => {
      if (this.paused || this.submitting) return;
      const curPart = this.parts[this.currentPartIdx]?.part || 1;
      this.attempt.timePerPart[curPart] = (this.attempt.timePerPart[curPart] || 0) + 1;

      if (this.attempt.remainingSec > 0) {
        this.attempt.remainingSec -= 1;
        this.updateTimerUI();
        if (this.attempt.remainingSec === 600 && !this.alert10) {
          this.alert10 = true;
          toast('10 minutes remaining!', 'warn', 5000);
        }
        if (this.attempt.remainingSec === 300 && !this.alert5) {
          this.alert5 = true;
          toast('5 minutes remaining — check your answers!', 'err', 5500);
        }
        if (this.attempt.remainingSec === 0) {
          toast('Time is up! Submitting your test.', 'err', 4000);
          this.submitTest(true);
        }
      }
    }, 1000);
  }

  updateTimerUI() {
    if (!this.timerEl) return;
    this.timerEl.textContent = fmtTime(this.attempt.remainingSec);
    this.timerEl.classList.toggle('is-warn', this.attempt.remainingSec <= 600 && this.attempt.remainingSec > 300);
    this.timerEl.classList.toggle('is-danger', this.attempt.remainingSec <= 300);
  }

  updateViolationBadge() {
    if (!this.violBadgeEl) return;
    const n = this.attempt.violations.length;
    this.violBadgeEl.style.display = n ? '' : 'none';
    this.violBadgeEl.textContent = `Warnings: ${n}/${this.settings.maxViolations || 3}`;
  }

  updateProgressPill() {
    if (!this.progressEl) return;
    const total = this.countTotalSlots();
    const done = this.countAnsweredSlots();
    this.progressEl.textContent = `${done}/${total}`;
  }

  countTotalSlots() {
    let n = 0;
    for (const p of this.parts) {
      for (const g of p.groups) {
        for (const q of g.questions) n += q.nums ? q.nums.length : 1;
      }
    }
    return n;
  }

  countAnsweredSlots() {
    let n = 0;
    for (const p of this.parts) {
      for (const g of p.groups) {
        for (const q of g.questions) {
          const v = this.attempt.responses[q.num];
          if (q.nums) n += Array.isArray(v) ? v.length : 0;
          else if (String(v ?? '').trim()) n += 1;
        }
      }
    }
    return n;
  }

  applyExamVisuals() {
    document.body.classList.add('in-exam');
    document.body.classList.toggle('exam-dark', this.settings.examTheme === 'dark');
    document.body.classList.toggle('exam-yellow', this.settings.examTheme === 'yellow');
    if (this.splitEl) {
      this.splitEl.style.setProperty('--exam-font', `${this.settings.examFontSize || 16}px`);
    }
  }

  // ---- Shell Layout ------------------------------------------------------
  renderShell() {
    this.teardownResizer();
    this.mountEl.innerHTML = '';

    this.timerEl = h('span', { class: 'exam-timer' }, fmtTime(this.attempt.remainingSec));
    this.progressEl = h('span', { class: 'badge mono', title: 'Questions answered' });
    this.updateProgressPill();

    this.violBadgeEl = h('span', { class: 'badge badge--danger', style: 'display:none' });
    this.updateViolationBadge();

    const partTabs = h('div', { class: 'part-tabs' }, this.parts.map((p, idx) =>
      h('button', {
        class: `part-tab ${idx === this.currentPartIdx ? 'is-active' : ''}`,
        dataset: { idx },
        title: `Switch to Part ${p.part} (Alt+${idx + 1})`,
        onclick: () => this.switchPart(idx),
      }, `Part ${p.part}`),
    ));

    const modeBadge = h('span', { class: `badge ${this.mode === 'strict' ? 'badge--danger' : this.mode === 'review' ? 'badge--ok' : 'badge--accent'}` },
      this.mode === 'strict' ? 'Strict Exam' : this.mode === 'review' ? `Review · Band ${fmtBand(this.attempt.graded?.band)}` : 'Practice Mode',
    );

    const noteCount = Object.keys(this.marks.notes || {}).length;
    this.notesBtn = h('button', {
      class: 'icon-btn',
      title: 'View your margin notes for this test',
      onclick: () => this.toggleNotesDrawer(),
    }, `Notes (${noteCount})`);

    const tools = h('div', { class: 'exam-tools' },
      h('button', {
        class: 'icon-btn', title: 'Smaller text', 'aria-label': 'Smaller text',
        onclick: () => { this.settings.examFontSize = Math.max(13, (this.settings.examFontSize || 16) - 1); setSetting('examFontSize', this.settings.examFontSize); this.applyExamVisuals(); },
      }, 'A−'),
      h('button', {
        class: 'icon-btn', title: 'Larger text', 'aria-label': 'Larger text',
        onclick: () => { this.settings.examFontSize = Math.min(22, (this.settings.examFontSize || 16) + 1); setSetting('examFontSize', this.settings.examFontSize); this.applyExamVisuals(); },
      }, 'A+'),
      h('button', {
        class: 'icon-btn', title: 'Switch contrast (Standard / Dark / Yellow)',
        onclick: () => {
          const order = ['standard', 'dark', 'yellow'];
          this.settings.examTheme = order[(order.indexOf(this.settings.examTheme) + 1) % order.length];
          setSetting('examTheme', this.settings.examTheme);
          this.applyExamVisuals();
          toast(`Theme: ${this.settings.examTheme}`, 'info', 1400);
        },
      }, '◐'),
      this.notesBtn,
      this.mode !== 'strict'
        ? h('button', {
            class: `icon-btn ${this.heatmap ? 'is-active' : ''}`, id: 'heatmap-btn', title: 'Toggle B2/C1/C2 vocabulary heatmap',
            onclick: () => this.toggleHeatmap(),
          }, 'Heatmap')
        : null,
      this.mode === 'practice'
        ? h('button', {
            class: 'icon-btn', id: 'pause-btn',
            onclick: (e) => {
              this.paused = !this.paused;
              e.currentTarget.textContent = this.paused ? 'Resume' : 'Pause';
            },
          }, 'Pause')
        : null,
      this.mode === 'strict'
        ? h('button', {
            class: 'icon-btn', title: 'Enter fullscreen',
            onclick: () => document.documentElement.requestFullscreen?.().catch(() => {}),
          }, '⛶')
        : null,
    );

    const actionBtn = this.mode === 'review'
      ? h('button', { class: 'btn btn--primary btn--sm', onclick: () => this.exitRoom() }, 'Back to Dashboard')
      : h('button', { class: 'btn btn--primary btn--sm', onclick: () => this.confirmFinish() }, 'Finish Test');

    const exitBtn = this.mode !== 'strict'
      ? h('button', { class: 'btn btn--secondary btn--sm', onclick: () => this.exitRoom() }, 'Exit')
      : null;

    const topBar = h('header', { class: 'exam-bar' },
      h('div', { class: 'exam-bar__left' },
        h('span', { class: 'exam-title', title: this.test.title }, this.test.title),
        modeBadge,
        this.mode !== 'review' ? this.progressEl : null,
        this.violBadgeEl,
      ),
      partTabs,
      h('div', { class: 'exam-bar__right' },
        this.mode !== 'review' ? this.timerEl : null,
        tools,
        exitBtn,
        actionBtn,
      ),
    );

    const reviewBanner = this.mode === 'review' && this.attempt.graded ? this.buildReviewBanner() : null;

    this.passagePanel = h('div', { class: 'exam-pane exam-pane--passage', tabindex: '0' });
    this.resizer = h('div', { class: 'exam-resizer', title: 'Drag to resize panels' });
    this.questionsPanel = h('div', { class: 'exam-pane exam-pane--questions', tabindex: '0' });
    this.notesDrawer = h('aside', { class: 'notes-drawer', style: 'display:none' });

    this.splitEl = h('div', { class: 'exam-split' },
      this.passagePanel,
      this.resizer,
      this.questionsPanel,
      this.notesDrawer,
    );

    this.navBar = h('footer', { class: 'exam-nav' });
    this.mountEl.append(h('div', { class: 'exam-shell' }, topBar, reviewBanner, this.splitEl, this.navBar));

    this.setupResizer();
    this.popover = new WordPopover([this.passagePanel, this.questionsPanel], {
      mode: this.mode,
      test: this.test,
      getPart: () => this.parts[this.currentPartIdx],
      getMarks: () => this.marks,
      onMarksChange: (m) => {
        this.marks = m;
        db.put('marks', m);
        if (this.notesBtn) this.notesBtn.textContent = `Notes (${Object.keys(m.notes || {}).length})`;
        if (this.notesOpen) this.renderNotesDrawer();
      },
      onWordSaved: (lem) => this.savedSet.add(lem),
      onWordLooked: (lem) => this.lookedSet.add(lem),
    });
  }

  toggleNotesDrawer() {
    this.notesOpen = !this.notesOpen;
    this.notesDrawer.style.display = this.notesOpen ? '' : 'none';
    this.notesBtn?.classList.toggle('is-active', this.notesOpen);
    if (this.notesOpen) this.renderNotesDrawer();
  }

  renderNotesDrawer() {
    const entries = Object.entries(this.marks.notes || {});
    this.notesDrawer.innerHTML = '';
    this.notesDrawer.append(
      h('div', { class: 'notes-drawer__head' },
        h('strong', {}, `Margin Notes (${entries.length})`),
        h('button', { class: 'pop-close', onclick: () => this.toggleNotesDrawer() }, '×'),
      ),
      entries.length
        ? h('div', { class: 'notes-drawer__list' }, entries.map(([wid, note]) => {
            const word = this.marks.noteWords?.[wid] || 'Highlighted word';
            const isQuestionMark = wid.startsWith('q-');
            const partNum = Number(isQuestionMark ? wid.split('-')[1] : wid.split('-')[0]) || 1;
            return h('div', { class: 'note-card' },
              h('div', { class: 'note-card__top' },
                h('strong', {}, word),
                h('span', { class: 'badge' }, isQuestionMark ? `Q · Part ${partNum}` : `Part ${partNum}`),
              ),
              h('p', {}, note),
              h('div', { class: 'note-card__actions' },
                h('button', {
                  class: 'link-btn small',
                  onclick: () => {
                    const pIdx = this.parts.findIndex((p) => p.part === partNum);
                    if (pIdx >= 0 && pIdx !== this.currentPartIdx) this.switchPart(pIdx);
                    setTimeout(() => {
                      const el = this.passagePanel.querySelector(`[data-wid="${wid}"]`)
                        || this.questionsPanel.querySelector(`[data-wid="${wid}"]`);
                      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }, 40);
                  },
                }, 'Jump to word'),
                h('button', {
                  class: 'link-btn small',
                  onclick: () => {
                    delete this.marks.notes[wid];
                    if (this.marks.noteWords) delete this.marks.noteWords[wid];
                    db.put('marks', this.marks);
                    if (this.notesBtn) this.notesBtn.textContent = `Notes (${Object.keys(this.marks.notes).length})`;
                    this.renderCurrentPart();
                    this.renderNotesDrawer();
                  },
                }, 'Delete'),
              ),
            );
          }))
        : h('p', { class: 'muted small', style: 'padding:12px 0' }, 'Double-click any word in the passage and click "+ Note" to save margin notes here.'),
    );
  }

  buildReviewBanner() {
    const g = this.attempt.graded;
    const typeChips = Object.entries(g.byType).map(([k, v]) =>
      h('span', { class: 'badge' }, `${TYPE_LABELS[k] || k}: ${v.correct}/${v.total}`),
    );
    const paraMapBtn = h('button', {
      class: `btn btn--secondary btn--sm ${this.paraphraseMapVisible ? 'is-active' : ''}`,
      id: 'pmap-toggle-btn',
      onclick: () => this.toggleParaphraseMap(),
    }, this.paraphraseMapVisible ? 'Hide Paraphrase Map' : 'Paraphrase Map');

    return h('div', { class: 'review-strip' },
      h('div', { class: 'review-strip__score' },
        h('strong', {}, `Score: ${g.raw} / ${g.total}`),
        h('span', { class: 'badge badge--accent' }, `Band ${fmtBand(g.band)}`),
        this.attempt.violations.length
          ? h('span', { class: 'badge badge--danger' }, `${this.attempt.violations.length} warning(s)`)
          : null,
      ),
      h('div', { class: 'review-strip__types' }, ...typeChips),
      h('div', { class: 'review-strip__right' }, paraMapBtn),
    );
  }

  async toggleParaphraseMap() {
    if (this.paraphraseMapVisible) {
      this.paraphraseMapVisible = false;
      this.activeParaphrase = null;
      this.updateParaMapBtn();
      this.renderPassageOnly();
      return;
    }

    const part = this.parts[this.currentPartIdx];
    if (!this.paraphraseMap[part.part]) {
      if (!(await hasAI())) {
        toast('Configure an AI provider (DeepSeek, Gemini, OpenRouter, Groq, etc.) in Settings first', 'warn', 3500);
        return;
      }
      const partItems = (this.attempt.graded?.items || []).filter((i) => i.part === part.part);
      const passageText = part.paragraphs.map((p) => (p.label ? `[${p.label}] ` : '') + p.text).join('\n\n');
      toast(`Mapping paraphrases onto Part ${part.part} passage...`, 'info', 2500);
      try {
        const data = await generatePassageParaphrases(passageText, partItems);
        this.paraphraseMap[part.part] = data.pairs || [];
      } catch (err) {
        toast(err.message, 'err', 4000);
        return;
      }
    }

    this.paraphraseMapVisible = true;
    this.activeParaphrase = this.paraphraseMap[part.part]?.[0] || null;
    this.updateParaMapBtn();
    this.renderPassageOnly();
  }

  updateParaMapBtn() {
    const btn = this.mountEl.querySelector('#pmap-toggle-btn');
    if (!btn) return;
    btn.classList.toggle('is-active', this.paraphraseMapVisible);
    btn.textContent = this.paraphraseMapVisible ? 'Hide Paraphrase Map' : 'Paraphrase Map';
  }

  _renderParaphraseLegend(pairs) {
    const detailEl = h('div', { class: 'pmap-bar__detail' });
    const updateDetail = (p) => {
      this.activeParaphrase = p;
      detailEl.innerHTML = '';
      if (!p) return;
      detailEl.append(
        h('span', { class: 'badge badge--accent mono' }, `Q${p.qNum}`),
        h('span', {},
          h('code', {}, p.questionPhrase), '  ↔  ', h('strong', {}, p.passagePhrase),
          p.note ? h('span', { class: 'muted' }, ` — ${p.note}`) : null,
        ),
      );
      this.passagePanel.querySelectorAll('.pmap-pill, .pmap-pin').forEach((el) => {
        el.classList.toggle('is-active', Number(el.dataset.q) === Number(p.qNum));
      });
    };

    const bar = h('div', { class: 'pmap-bar' },
      h('div', { class: 'pmap-bar__top' },
        h('strong', {}, `Paraphrase Map (${pairs.length})`),
        h('div', { class: 'pmap-pills' }, pairs.map((p) =>
          h('button', {
            type: 'button',
            class: 'pmap-pill mono',
            dataset: { q: p.qNum },
            onclick: () => {
              updateDetail(p);
              const pin = this.passagePanel.querySelector(`.pmap-pin[data-q="${p.qNum}"]`);
              pin?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              const qAnchor = document.getElementById(`q-anchor-${p.qNum}`);
              qAnchor?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            },
          }, `Q${p.qNum}`),
        )),
        h('button', {
          type: 'button',
          class: 'pop-close',
          title: 'Hide Paraphrase Map',
          onclick: () => this.toggleParaphraseMap(),
        }, '×'),
      ),
      detailEl,
    );

    if (this.activeParaphrase) updateDetail(this.activeParaphrase);
    return { bar, updateDetail };
  }

  setupResizer() {
    let dragging = false;
    this._onResizeDown = (e) => { dragging = true; e.preventDefault(); document.body.style.cursor = 'col-resize'; };
    this._onResizeMove = (e) => {
      if (!dragging || !this.splitEl) return;
      const rect = this.splitEl.getBoundingClientRect();
      const pct = Math.max(25, Math.min(75, ((e.clientX - rect.left) / rect.width) * 100));
      this.passagePanel.style.flex = `0 0 ${pct}%`;
    };
    this._onResizeUp = () => { if (dragging) { dragging = false; document.body.style.cursor = ''; } };
    this.resizer.addEventListener('mousedown', this._onResizeDown);
    window.addEventListener('mousemove', this._onResizeMove);
    window.addEventListener('mouseup', this._onResizeUp);
  }

  teardownResizer() {
    if (this._onResizeMove) window.removeEventListener('mousemove', this._onResizeMove);
    if (this._onResizeUp) window.removeEventListener('mouseup', this._onResizeUp);
  }

  async toggleHeatmap() {
    this.heatmap = !this.heatmap;
    const btn = this.mountEl.querySelector('#heatmap-btn');
    btn?.classList.toggle('is-active', this.heatmap);
    const part = this.parts[this.currentPartIdx];
    if (this.heatmap && !this.cefrCache[part.part] && (await hasAI())) {
      toast('Tagging B2/C1/C2 academic words...', 'info', 2000);
      try {
        const text = part.paragraphs.map((p) => p.text).join('\n');
        this.cefrCache[part.part] = await tagDifficulty(text);
      } catch { /* fallback heuristic */ }
    }
    this.renderPassageOnly();
  }

  switchPart(idx) {
    if (idx < 0 || idx >= this.parts.length) return;
    this.currentPartIdx = idx;
    this.evidenceText = '';
    this.mountEl.querySelectorAll('.part-tab').forEach((b, i) => b.classList.toggle('is-active', i === idx));
    this.renderCurrentPart();
    this.renderNavBar();
    this.passagePanel.scrollTop = 0;
    this.questionsPanel.scrollTop = 0;
  }

  renderPassageOnly() {
    const part = this.parts[this.currentPartIdx];
    renderPassage(this.passagePanel, part, {
      marks: this.marks,
      savedSet: this.savedSet,
      lookedSet: this.lookedSet,
      heatmap: this.heatmap,
      cefrMap: this.cefrCache[part.part] || null,
      evidenceText: this.evidenceText,
    });

    if (this.paraphraseMapVisible && this.paraphraseMap[part.part]?.length) {
      const pairs = this.paraphraseMap[part.part];
      const { bar, updateDetail } = this._renderParaphraseLegend(pairs);
      this.passagePanel.prepend(bar);
      applyPassageParaphraseMap(this.passagePanel, pairs, (pair) => {
        updateDetail(pair);
        const qAnchor = document.getElementById(`q-anchor-${pair.qNum}`);
        qAnchor?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      if (this.activeParaphrase) updateDetail(this.activeParaphrase);
    }

    if (this.evidenceText) {
      const ev = this.passagePanel.querySelector('.is-evidence');
      ev?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  renderCurrentPart() {
    this.renderPassageOnly();
    const part = this.parts[this.currentPartIdx];
    this.questionsPanel.innerHTML = '';

    const wrap = h('div', { class: 'q-wrap' },
      h('div', { class: 'q-part-head' },
        h('h3', {}, `Part ${part.part} Questions`),
        this.mode !== 'strict'
          ? h('span', { class: 'q-hint' }, 'Double-click any word for original + exact-context meaning, or drag a sentence to break it down.')
          : h('span', { class: 'q-hint' }, 'Double-click any word to highlight or add a margin note.'),
      ),
    );

    const gradedMap = new Map();
    if (this.mode === 'review' && this.attempt.graded) {
      for (const item of this.attempt.graded.items) gradedMap.set(item.num, item);
    }

    for (const g of part.groups) wrap.append(this.renderGroup(g, part, gradedMap));
    this.questionsPanel.append(wrap);
    tokenizeQuestionsPane(this.questionsPanel, part.part, {
      marks: this.marks,
      savedSet: this.savedSet,
      lookedSet: this.lookedSet,
    });
  }

  // Helper: render text containing inline {{qN}} blank tokens into a container node
  _appendInlineBlanks(parent, text, gradedMap, disabled) {
    // Also clean legacy AI-saved "[N] ... {{qN}}" so brackets never duplicate the input
    const cleaned = String(text || '').replace(/\[(\d{1,2})\](?=[\s\S]*\{\{q\1\}\})/g, '').replace(/\[(\d{1,2})\]/g, '{{q$1}}');
    const segs = cleaned.split(/(\{\{q\d+\}\})/g);
    for (const seg of segs) {
      const m = seg.match(/^\{\{q(\d+)\}\}$/);
      if (!m) { parent.append(document.createTextNode(seg)); continue; }
      const num = Number(m[1]);
      const val = this.attempt.responses[num] || '';
      const gr = gradedMap.get(num);
      const inp = h('input', {
        type: 'text',
        class: `q-blank ${gr ? (gr.isCorrect ? 'is-correct' : 'is-wrong') : ''}`,
        id: `q-anchor-${num}`,
        placeholder: String(num),
        value: val,
        disabled,
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: (e) => { this.setAnswer(num, e.target.value); },
      });
      parent.append(h('span', { class: 'q-blank-wrap' }, inp));
      if (gr) {
        const tag = h('button', {
          type: 'button',
          class: gr.isCorrect ? 'q-corr-tag is-btn' : 'q-corr-tag is-btn is-fix',
          title: `Click to view Q${num} explanation & highlight passage evidence`,
          onclick: () => this._openExplanationFor(num),
        }, gr.isCorrect ? `✓ Q${num}` : `✓ ${gr.expectedDisplay || '—'} · ?`);
        parent.append(tag);
      }
    }
  }

  _openExplanationFor(num) {
    const row = this.questionsPanel?.querySelector(`[data-review-q="${num}"]`);
    if (!row) return;
    const fold = row.closest('details.q-review-fold');
    if (fold) fold.open = true;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const btn = row.querySelector('.q-explain-btn');
    btn?.click();
  }

  _buildGroupReviewFold(g, part, gradedMap) {
    const rows = [];
    for (const q of g.questions) {
      const gr = gradedMap.get(q.num);
      if (gr) rows.push(this.buildReviewRow(q, gr, g, part, true));
    }
    if (!rows.length) return null;
    const nums = g.questions.map((q) => q.num);
    const rangeLbl = nums.length > 1 ? `Q${nums[0]}–Q${nums[nums.length - 1]}` : `Q${nums[0]}`;
    const rightCount = rows.filter((_, i) => gradedMap.get(g.questions[i]?.num)?.isCorrect).length;
    return h('details', { class: 'q-review-fold' },
      h('summary', { class: 'q-review-fold__head' },
        h('span', {}, `Answer Explanations (${rangeLbl})`),
        h('span', { class: 'badge mono' }, `${rightCount}/${rows.length} correct · Click any ✓ pill or expand`),
      ),
      h('div', { class: 'q-review-fold__body' }, ...rows),
    );
  }

  renderGroup(g, part, gradedMap) {
    const disabled = this.mode === 'review';
    const card = h('section', { class: 'q-group' },
      h('div', { class: 'q-group__head' },
        h('h4', {}, g.heading),
        g.wordLimit ? h('span', { class: 'badge badge--warn' }, g.wordLimit) : null,
      ),
      g.instructions ? h('p', { class: 'q-group__instr' }, g.instructions) : null,
    );

    if (g.optionBox) {
      card.append(
        h('div', { class: 'q-optbox' },
          h('div', { class: 'q-optbox__title' }, g.optionBox.title),
          h('ul', { class: 'q-optbox__list' }, g.optionBox.items.map((it) =>
            h('li', {}, it.key ? h('strong', { class: 'q-optbox__key' }, `${it.key}. `) : null, it.text),
          )),
        ),
      );
    }

    // A) Table Completion (real bordered HTML table with inline blanks inside cells!)
    if (g.table?.rows?.length) {
      const thead = g.table.headers?.length
        ? h('thead', {}, h('tr', {}, g.table.headers.map((hd) => h('th', {}, hd))))
        : null;
      const tbody = h('tbody', {}, g.table.rows.map((row) =>
        h('tr', {}, row.map((cell) => {
          const text = typeof cell === 'string' ? cell : (cell?.text || '');
          const td = h('td', { class: cell?.bold ? 'is-bold' : '' });
          this._appendInlineBlanks(td, text, gradedMap, disabled);
          return td;
        })),
      ));
      card.append(h('div', { class: 'q-table-wrap' }, h('table', { class: 'q-table' }, thead, tbody)));

      if (this.mode === 'review') {
        const fold = this._buildGroupReviewFold(g, part, gradedMap);
        if (fold) card.append(fold);
      }
      return card;
    }

    // B) Radio-Grid Matching Table (@MINDLESS_WRITER / CD-IELTS matrix)
    if (g.type === 'matching' && g.matchingStyle === 'grid' && g.gridHeaders?.length) {
      const thead = h('thead', {},
        h('tr', {},
          h('th', { class: 'q-grid-stmt' }, ''),
          ...g.gridHeaders.map((hd) => h('th', { class: 'q-grid-col' }, hd)),
        ),
      );
      const tbody = h('tbody', {}, g.questions.map((q) => {
        const gr = gradedMap.get(q.num);
        const cur = this.attempt.responses[q.num] || '';
        return h('tr', {
          id: `q-anchor-${q.num}`,
          class: gr ? (gr.isCorrect ? 'is-correct' : 'is-wrong') : '',
        },
          h('td', { class: 'q-grid-stmt' },
            h('span', { class: 'q-num', style: 'margin-right:8px' }, String(q.num)),
            q.text,
          ),
          ...g.gridHeaders.map((opt) =>
            h('td', { class: 'q-grid-cell' },
              h('label', { class: 'q-grid-lbl' },
                h('input', {
                  type: 'radio', name: `rq_${q.num}`, value: opt, checked: cur === opt, disabled,
                  onchange: () => this.setAnswer(q.num, opt),
                }),
              ),
            ),
          ),
        );
      }));
      card.append(h('div', { class: 'q-table-wrap' }, h('table', { class: 'q-table q-match-grid' }, thead, tbody)));

      if (this.mode === 'review') {
        const fold = this._buildGroupReviewFold(g, part, gradedMap);
        if (fold) card.append(fold);
      }
      return card;
    }

    // C) Notes / Bulleted / Summary Completion (inline blanks inside bullets & paragraphs)
    if (g.type === 'completion' && g.blocks?.length) {
      const sumBox = h('div', { class: 'q-summary' });
      let currentUl = null;

      for (const block of g.blocks) {
        const bType = block.type || (block.heading ? 'heading' : 'paragraph');
        if (bType === 'bullet') {
          if (!currentUl) { currentUl = h('ul', { class: 'q-bullets' }); sumBox.append(currentUl); }
          const li = h('li', {});
          this._appendInlineBlanks(li, block.text, gradedMap, disabled);
          currentUl.append(li);
          continue;
        }
        currentUl = null;
        if (bType === 'title') {
          sumBox.append(h('h5', { class: 'q-summary__title' }, block.text));
        } else if (bType === 'heading' || block.heading) {
          sumBox.append(h('h6', { class: 'q-summary__head' }, block.text));
        } else {
          const p = h('p', { class: 'q-summary__p' });
          this._appendInlineBlanks(p, block.text, gradedMap, disabled);
          sumBox.append(p);
        }
      }
      card.append(sumBox);

      if (this.mode === 'review') {
        const fold = this._buildGroupReviewFold(g, part, gradedMap);
        if (fold) card.append(fold);
      }
      return card;
    }

    // D) Standard per-question items (TFNG, YNNG, MCQ, MCQ_MULTI, Select Matching)
    for (const q of g.questions) {
      const gr = gradedMap.get(q.num);
      const qBox = h('div', {
        class: `q-item ${gr ? (gr.isCorrect ? 'is-correct' : 'is-wrong') : ''}`,
        id: `q-anchor-${q.num}`,
      });

      const flagBtn = this.mode !== 'review'
        ? h('button', {
            class: `q-flag ${this.attempt.flagged.includes(q.num) ? 'is-flagged' : ''}`,
            title: 'Flag for review',
            onclick: (e) => { this.toggleFlag(q.num); e.currentTarget.classList.toggle('is-flagged'); },
          }, '⚑')
        : null;

      const labelNum = q.nums ? `${q.nums[0]}–${q.nums[q.nums.length - 1]}` : String(q.num);

      if (q.type === 'tfng' || q.type === 'ynng') {
        qBox.append(
          h('div', { class: 'q-stem' },
            h('span', { class: 'q-num' }, labelNum),
            h('span', { class: 'q-text' }, q.text),
            flagBtn,
          ),
          h('div', { class: 'q-pills' }, q.options.map((opt) => {
            const active = this.attempt.responses[q.num] === opt;
            return h('label', { class: `q-pill ${active ? 'is-checked' : ''}` },
              h('input', {
                type: 'radio', name: `rq_${q.num}`, value: opt, checked: active, disabled,
                onchange: (e) => {
                  this.setAnswer(q.num, opt);
                  e.target.closest('.q-pills').querySelectorAll('.q-pill').forEach((l) => l.classList.remove('is-checked'));
                  e.target.closest('.q-pill').classList.add('is-checked');
                },
              }),
              opt,
            );
          })),
        );
      } else if (q.type === 'mcq') {
        const opts = (q.options || []).map((o, idx) => normalizeOption(o, idx));
        qBox.append(
          h('div', { class: 'q-stem' },
            h('span', { class: 'q-num' }, labelNum),
            h('span', { class: 'q-text' }, q.text),
            flagBtn,
          ),
          h('div', { class: 'q-opts' }, opts.map((opt) => {
            const active = this.attempt.responses[q.num] === opt.key;
            return h('label', { class: `q-opt ${active ? 'is-checked' : ''}` },
              h('input', {
                type: 'radio', name: `rq_${q.num}`, value: opt.key, checked: active, disabled,
                onchange: (e) => {
                  this.setAnswer(q.num, opt.key);
                  e.target.closest('.q-opts').querySelectorAll('.q-opt').forEach((l) => l.classList.remove('is-checked'));
                  e.target.closest('.q-opt').classList.add('is-checked');
                },
              }),
              h('strong', { class: 'q-opt__key' }, opt.key),
              h('span', {}, opt.text),
            );
          })),
        );
      } else if (q.type === 'mcq_multi') {
        const opts = (q.options || []).map((o, idx) => normalizeOption(o, idx));
        const picked = Array.isArray(this.attempt.responses[q.num]) ? [...this.attempt.responses[q.num]] : [];
        const limit = q.chooseCount || 2;
        qBox.append(
          h('div', { class: 'q-stem' },
            h('span', { class: 'q-num' }, labelNum),
            h('span', { class: 'q-text' }, `${q.text} (Choose ${limit})`),
            flagBtn,
          ),
          h('div', { class: 'q-opts' }, opts.map((opt) => {
            const active = picked.includes(opt.key);
            return h('label', { class: `q-opt ${active ? 'is-checked' : ''}` },
              h('input', {
                type: 'checkbox', value: opt.key, checked: active, disabled,
                onchange: (e) => {
                  const cur = Array.isArray(this.attempt.responses[q.num]) ? [...this.attempt.responses[q.num]] : [];
                  if (e.target.checked) {
                    if (cur.length >= limit) {
                      e.target.checked = false;
                      toast(`You can choose at most ${limit} options`, 'warn', 2000);
                      return;
                    }
                    cur.push(opt.key);
                  } else {
                    const i = cur.indexOf(opt.key);
                    if (i >= 0) cur.splice(i, 1);
                  }
                  this.setAnswer(q.num, cur);
                  e.target.closest('.q-opt').classList.toggle('is-checked', e.target.checked);
                },
              }),
              h('strong', { class: 'q-opt__key' }, opt.key),
              h('span', {}, opt.text),
            );
          })),
        );
      } else if (q.type === 'matching') {
        const val = this.attempt.responses[q.num] || '';
        const sel = h('select', {
          class: 'q-select', disabled,
          onchange: (e) => this.setAnswer(q.num, e.target.value),
        },
          h('option', { value: '' }, '— Choose —'),
          ...(q.options || []).map((o) => h('option', { value: o, selected: val === o }, o)),
        );
        qBox.append(
          h('div', { class: 'q-match-row' },
            h('span', { class: 'q-num' }, labelNum),
            h('span', { class: 'q-text' }, q.text),
            sel,
            flagBtn,
          ),
        );
      }

      if (this.mode === 'review' && gr) qBox.append(this.buildReviewRow(q, gr, g, part));
      card.append(qBox);
    }

    return card;
  }

  buildReviewRow(q, gr, group, part, showNum = false) {
    const expBox = h('div', { class: 'q-ai-exp' });
    const btn = h('button', {
      class: 'btn btn--secondary btn--sm q-explain-btn',
      onclick: async () => {
        if (!(await hasAI())) {
          toast('Configure an AI provider (DeepSeek, Gemini, OpenRouter, Groq, etc.) in Settings for AI Evidence', 'warn', 3500);
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Finding evidence...';
        try {
          const passageText = part.paragraphs.map((p) => (p.label ? `[${p.label}] ` : '') + p.text).join('\n\n');
          const res = await explainAnswer({
            question: q.text,
            instructions: group.instructions,
            correct: gr.expectedDisplay,
            given: gr.given,
            passage: passageText,
          });
          if (res.evidence) {
            this.evidenceText = res.evidence;
            this.renderPassageOnly();
          }
          expBox.innerHTML = '';
          expBox.append(
            ...[
              res.evidence ? h('p', { class: 'exp-ev' }, h('strong', {}, 'Evidence in passage: '), `“${res.evidence}”`) : null,
              res.why ? h('p', { class: 'exp-why' }, h('strong', {}, 'Why: '), res.why) : null,
              res.paraphrases?.length
                ? h('div', { class: 'exp-para' },
                    h('strong', {}, 'Paraphrase map:'),
                    h('ul', {}, res.paraphrases.map((p) => h('li', {}, h('code', {}, p.question), '  ↔  ', h('strong', {}, p.passage)))),
                  )
                : null,
              res.tip ? h('p', { class: 'exp-tip' }, h('strong', {}, 'Tip: '), res.tip) : null,
            ].filter(Boolean),
          );
          btn.textContent = 'Highlight evidence again';
          btn.disabled = false;
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Explain & Evidence';
          toast(err.message, 'err');
        }
      },
    }, 'Explain & Evidence');

    return h('div', { class: 'q-review-bar', dataset: { reviewQ: q.num } },
      h('div', { class: 'q-review-ans' },
        h('div', { class: 'q-review-meta' },
          showNum ? h('span', { class: 'q-num' }, `Q${q.num}`) : null,
          gr.isCorrect
            ? h('span', { class: 'status-ok' }, `✓ Correct (${gr.given || gr.expectedDisplay})`)
            : h('span', { class: 'status-err' }, `✗ Your answer: ${gr.given || '(blank)'}  ·  Correct: ${gr.expectedDisplay || '—'}`),
        ),
        btn,
      ),
      expBox,
    );
  }

  setAnswer(num, value) {
    this.attempt.responses[num] = value;
    this.updateProgressPill();
    this.renderNavBar();
  }

  toggleFlag(num) {
    const i = this.attempt.flagged.indexOf(num);
    if (i >= 0) this.attempt.flagged.splice(i, 1);
    else this.attempt.flagged.push(num);
    this.renderNavBar();
  }

  renderNavBar() {
    if (!this.navBar) return;
    this.navBar.innerHTML = '';
    const gradedMap = new Map();
    if (this.mode === 'review' && this.attempt.graded) {
      for (const item of this.attempt.graded.items) gradedMap.set(item.num, item);
    }

    const groupsWrap = h('div', { class: 'nav-nums' });
    this.parts.forEach((part, pIdx) => {
      const partSpan = h('div', { class: `nav-part ${pIdx === this.currentPartIdx ? 'is-current' : ''}` },
        h('span', { class: 'nav-part__lbl' }, `P${part.part}`),
      );
      for (const g of part.groups) {
        for (const q of g.questions) {
          const nums = q.nums || [q.num];
          for (const n of nums) {
            const val = this.attempt.responses[q.num];
            const answered = Array.isArray(val) ? val.length > 0 : String(val ?? '').trim() !== '';
            const flagged = this.attempt.flagged.includes(q.num);
            const gr = gradedMap.get(n);
            const cls = ['nav-q'];
            if (gr) cls.push(gr.isCorrect ? 'is-correct' : 'is-wrong');
            else if (answered) cls.push('is-answered');
            if (flagged) cls.push('is-flagged');

            partSpan.append(h('button', {
              class: cls.join(' '),
              onclick: () => {
                if (this.currentPartIdx !== pIdx) this.switchPart(pIdx);
                setTimeout(() => {
                  const target = document.getElementById(`q-anchor-${q.num}`);
                  target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  target?.focus?.();
                }, 30);
              },
            }, String(n)));
          }
        }
      }
      groupsWrap.append(partSpan);
    });

    const prevBtn = h('button', {
      class: 'btn btn--secondary btn--sm',
      disabled: this.currentPartIdx === 0,
      onclick: () => this.switchPart(this.currentPartIdx - 1),
    }, '← Prev Part');
    const nextBtn = h('button', {
      class: 'btn btn--secondary btn--sm',
      disabled: this.currentPartIdx === this.parts.length - 1,
      onclick: () => this.switchPart(this.currentPartIdx + 1),
    }, 'Next Part →');

    this.navBar.append(prevBtn, groupsWrap, nextBtn);
  }

  async confirmFinish() {
    const gradedPreview = gradeAttempt(this.test, this.attempt.responses, this.partOnly);
    const unanswered = gradedPreview.items.filter((i) => !String(i.given || '').trim()).length;

    const ok = await modal({
      title: 'Finish test and see results?',
      body: unanswered
        ? `<p>You still have <strong>${unanswered}</strong> unanswered question(s) out of ${gradedPreview.total}.</p><p>Once you submit, your score and band will be calculated and all AI review tools will unlock.</p>`
        : `<p>All <strong>${gradedPreview.total}</strong> questions are answered. Ready to submit?</p>`,
      buttons: [
        { label: 'Keep working', value: false },
        { label: 'Submit test', value: true, primary: true },
      ],
    });
    if (ok) await this.submitTest(false);
  }

  async submitTest(auto = false) {
    if (this.submitting) return;
    this.submitting = true;
    clearInterval(this.timerId);
    clearInterval(this.autosaveId);
    this.teardownStrictGuard();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});

    const graded = gradeAttempt(this.test, this.attempt.responses, this.partOnly);
    this.attempt.finishedAt = Date.now();
    this.attempt.graded = graded;
    await db.put('attempts', this.attempt);
    await recordMistakes(this.test, graded);

    toast(auto ? `Submitted automatically · Band ${fmtBand(graded.band)}` : `Score: ${graded.raw}/${graded.total} · Band ${fmtBand(graded.band)}`, 'ok', 4500);

    this.mode = 'review';
    this.submitting = false;
    this.popover?.destroy();
    this.renderShell();
    this.renderCurrentPart();
    this.renderNavBar();
  }

  async exitRoom() {
    if (this.mode !== 'review') await this.saveDraft();
    this.destroy();
    this.onExit?.();
  }
}
