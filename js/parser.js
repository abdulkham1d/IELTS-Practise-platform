// Universal IELTS Reading HTML Import Engine.
// Natively supports:
//   - "Full CDI" template (.reading-passage, .question, '1': 'TRUE')
//   - "@MINDLESS_WRITER" / Reading (N) template (.passage-set, .q-group, .notes-block, .notes-table, .matching-table, .q-item.mcq-item, 'q1': "FALSE")
//   - Generic IELTS HTML files + Multi-AI fallback with strict normalization
// Never executes uploaded scripts or injects raw HTML; strips all channel links, ads, and hidden answer notes.
import { uid } from './util.js';
import { askAI, hasAI } from './ai.js';

// Extract JS answer key: supports both '1': 'TRUE' AND 'q1': ["pit", "ground"], single/double quotes, comments.
export function extractAnswerKey(htmlText) {
  const answers = {};
  const match =
    htmlText.match(/(?:const|let|var)\s+correctAnswers\s*=\s*\{([\s\S]*?)\}\s*;?/) ||
    htmlText.match(/correctAnswers\s*=\s*\{([\s\S]*?)\}\s*;?/) ||
    htmlText.match(/(?:const|let|var)\s+answers\s*=\s*\{([\s\S]*?)\}\s*;?/);
  if (!match) return answers;

  const body = match[1].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  // Supports '1': 'TRUE', 'q1': ['a', 'b'], AND range keys 'q25-q26': ['A', 'C']
  const entryRe = /['"]?q?(\d+)(?:\s*[-–]\s*q?(\d+))?['"]?\s*:\s*(\[[^\]]*\]|'(?:\\'|[^'])*'|"(?:\\"|[^"])*")/gi;
  let m;
  while ((m = entryRe.exec(body))) {
    const startNum = Number(m[1]);
    const endNum = m[2] ? Number(m[2]) : startNum;
    const raw = m[3].trim();
    const vals = [];
    if (raw.startsWith('[')) {
      const itemRe = /'(?:\\'|[^'])*'|"(?:\\"|[^"])*"/g;
      let im;
      while ((im = itemRe.exec(raw))) vals.push(unescapeStr(im[0].slice(1, -1)));
    } else {
      vals.push(unescapeStr(raw.slice(1, -1)));
    }
    if (!vals.length) continue;
    if (endNum > startNum) {
      // Distribute paired multi-select answers across startNum..endNum
      for (let n = startNum, idx = 0; n <= endNum; n++, idx++) {
        answers[n] = vals[idx] ? [vals[idx]] : vals;
      }
    } else {
      answers[startNum] = vals;
    }
  }
  return answers;
}

function unescapeStr(s) {
  return s.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
}

const cleanText = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

// Normalize any option shape (string "A. foo", {key, text}, {letter, label}) -> { key, text }
export function normalizeOption(opt, idx = 0) {
  const fallbackKey = String.fromCharCode(65 + idx);
  if (typeof opt === 'string') {
    const t = cleanText(opt);
    const m = t.match(/^([A-Z])[.):\s]+([\s\S]+)$/);
    return m ? { key: m[1], text: cleanText(m[2]) } : { key: fallbackKey, text: t };
  }
  if (opt && typeof opt === 'object') {
    const key = cleanText(opt.key || opt.letter || opt.value || fallbackKey);
    let text = cleanText(opt.text || opt.label || opt.content || '');
    if (key && text) {
      const leadRe = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.):]?\\s+`, 'i');
      text = text.replace(leadRe, '');
    }
    return { key: key || fallbackKey, text };
  }
  return { key: fallbackKey, text: String(opt || '') };
}

// Convert any AI-style blank markers ([10], (10), ___ (10), ____10____) into {{q10}} inline
function normalizeBlankTokens(text, expectedNums = []) {
  let out = String(text || '');
  // Replace [10] or ___ [10] ___ or ____ (10) -> {{q10}}
  out = out.replace(/_{2,}\s*[\[(]?(\d{1,2})[\])]?\s*_{0,}/g, '{{q$1}}');
  out = out.replace(/\[(\d{1,2})\]/g, '{{q$1}}');
  // Avoid double tokens if AI put both [10] and {{q10}}
  for (const n of expectedNums) {
    const dupRe = new RegExp(`(\\{\\{q${n}\\}\\}[\\s\\S]*?)\\{\\{q${n}\\}\\}`, 'g');
    out = out.replace(dupRe, '$1');
  }
  return out;
}

function parsePassage(el, index) {
  const clone = el.cloneNode(true);
  // Strip scripts, styles, branding, AND hidden answer/explanation annotations (.t-qmark, .t-note)
  clone.querySelectorAll('script, style, .telegram-link, a[href*="t.me"], .t-qmark, .t-note, .passage-intro').forEach((n) => n.remove());

  let title = '';
  const titleEl = clone.querySelector('.passage-title, h4, h3, h2, h1');
  if (titleEl) {
    title = cleanText(titleEl.textContent);
    titleEl.remove();
  }

  let subtitle = '';
  const subEl = clone.querySelector('.passage-subtitle');
  if (subEl) {
    subtitle = cleanText(subEl.textContent);
    subEl.remove();
  }

  const bodyRoot = clone.querySelector('.passage-text') || clone;
  const paragraphs = [];
  if (subtitle) paragraphs.push({ label: '', text: subtitle, heading: false, subtitle: true });

  for (const p of bodyRoot.querySelectorAll('p')) {
    // Check explicit .para-label span first (@MINDLESS_WRITER format)
    const labelSpan = p.querySelector(':scope > .para-label');
    if (labelSpan) {
      const lbl = cleanText(labelSpan.textContent).replace(/[.):]+$/, '');
      labelSpan.remove();
      const rest = cleanText(p.textContent);
      if (rest) {
        paragraphs.push({ label: lbl, text: rest, heading: false });
        continue;
      }
    }

    const rawText = cleanText(p.textContent);
    if (!rawText) continue;

    const firstStrong = p.querySelector(':scope > strong, :scope > b');
    const strongText = firstStrong ? cleanText(firstStrong.textContent) : '';

    // Sub-heading: entire <p> is bold text (more than 2 chars, not just a paragraph letter)
    if (strongText && strongText === rawText && rawText.length > 2 && !/^[A-Z]\.?$/.test(rawText)) {
      paragraphs.push({ label: '', text: rawText, heading: true });
      continue;
    }

    // Format (a): <p><strong>A</strong>&nbsp;&nbsp;Body text...</p>
    if (firstStrong && /^[A-Z]$/.test(strongText)) {
      const rest = cleanText(rawText.slice(strongText.length));
      if (rest) {
        paragraphs.push({ label: strongText, text: rest, heading: false });
        continue;
      }
    }

    // Format (b): <p>(A) Body text...</p>
    const parenMatch = rawText.match(/^\(([A-Z])\)\s+([\s\S]+)$/);
    if (parenMatch) {
      paragraphs.push({ label: parenMatch[1], text: cleanText(parenMatch[2]), heading: false });
      continue;
    }

    paragraphs.push({ label: '', text: rawText, heading: false });
  }

  if (!paragraphs.length) {
    const fallback = cleanText(bodyRoot.textContent);
    if (fallback) {
      for (const chunk of fallback.split(/\n{2,}/)) {
        const t = cleanText(chunk);
        if (t) paragraphs.push({ label: '', text: t, heading: false });
      }
    }
  }

  return {
    part: index + 1,
    title: title || `Passage ${index + 1}`,
    paragraphs,
  };
}

// Parse option boxes: supports both .example-box (Full CDI) AND table.match-list-table (@MINDLESS_WRITER)
function parseOptionBox(groupEl) {
  const listTable = groupEl.querySelector('table.match-list-table');
  if (listTable) {
    const title = cleanText(listTable.querySelector('thead th')?.textContent || '') || 'Options';
    const items = [];
    for (const tr of listTable.querySelectorAll('tbody tr')) {
      const cells = [...tr.querySelectorAll('td')];
      if (cells.length >= 2) {
        items.push({ key: cleanText(cells[0].textContent), text: cleanText(cells[1].textContent) });
      } else if (cells.length === 1) {
        items.push({ key: '', text: cleanText(cells[0].textContent) });
      }
    }
    if (items.length) return { title, items };
  }

  const boxEl = groupEl.querySelector('.example-box');
  if (!boxEl) return null;
  const titleEl = boxEl.querySelector('p strong, h4, h5, strong');
  const title = titleEl ? cleanText(titleEl.textContent) : 'Options';
  const items = [];
  for (const li of boxEl.querySelectorAll('li')) {
    const text = cleanText(li.textContent);
    if (!text) continue;
    const strongKey = li.querySelector(':scope > strong, :scope > b');
    if (strongKey) {
      const k = cleanText(strongKey.textContent).replace(/[.)]+$/, '');
      const rest = cleanText(text.slice(cleanText(strongKey.textContent).length)).replace(/^[.):\s]+/, '');
      if (k && rest) { items.push({ key: k, text: rest }); continue; }
    }
    const m = text.match(/^([ivxlcdm]+|[A-Z])[.)]\s+([\s\S]+)$/i);
    if (m) items.push({ key: m[1], text: cleanText(m[2]) });
    else items.push({ key: '', text });
  }
  return items.length ? { title, items } : null;
}

function extractWordLimit(text) {
  const m = text.match(/(ONE WORD ONLY|NO MORE THAN (?:ONE|TWO|THREE|FOUR) WORDS?(?:\s+AND\/OR A NUMBER)?|ONE WORD AND\/OR A NUMBER)/i);
  return m ? m[1].toUpperCase() : '';
}

function formatRange(start, end) {
  if (!start) return 'Questions';
  return end && end !== start ? `Questions ${start}–${end}` : `Question ${start}`;
}

function parseQuestionGroup(groupEl, answerKey) {
  const qStart = Number(groupEl.dataset.qStart) || 0;
  const qEnd = Number(groupEl.dataset.qEnd) || 0;

  const optionBox = parseOptionBox(groupEl);

  // Extract heading & instructions (supports BOTH .question-prompt AND .q-group-header + .q-instruction)
  let heading = cleanText(groupEl.querySelector('.q-group-header')?.textContent || '');
  let instructions = '';

  const instrEl = groupEl.querySelector('.q-instruction');
  const promptEl = groupEl.querySelector('.question-prompt');
  if (instrEl) {
    const clone = instrEl.cloneNode(true);
    clone.querySelectorAll('.example-box, table.match-list-table').forEach((n) => n.remove());
    const ps = [...clone.querySelectorAll('p')].map((p) => cleanText(p.textContent)).filter(Boolean);
    instructions = ps.length ? ps.join('\n') : cleanText(clone.textContent);
  } else if (promptEl) {
    const pClone = promptEl.cloneNode(true);
    pClone.querySelectorAll('.example-box').forEach((n) => n.remove());
    const ps = [...pClone.querySelectorAll('p')].map((p) => cleanText(p.textContent)).filter(Boolean);
    if (ps.length) {
      const first = ps[0];
      const qm = first.match(/^(Questions?\s+\d+(?:\s*(?:[-–]|and)\s*\d+)?)\s*([\s\S]*)$/i);
      if (qm) {
        if (!heading) heading = qm[1];
        const rest = cleanText(qm[2]);
        instructions = [rest, ...ps.slice(1)].filter(Boolean).join('\n');
      } else {
        instructions = ps.join('\n');
      }
    }
  }

  const wordLimit = extractWordLimit(instructions);
  const questions = [];

  // 1) TFNG / YNNG
  const tfEls = [...groupEl.querySelectorAll('.tf-question')];
  if (tfEls.length) {
    const firstValues = [...tfEls[0].querySelectorAll('input[type="radio"]')].map((i) => i.value.toUpperCase());
    const type = firstValues.includes('YES') ? 'ynng' : 'tfng';
    const options = type === 'ynng' ? ['YES', 'NO', 'NOT GIVEN'] : ['TRUE', 'FALSE', 'NOT GIVEN'];
    for (const el of tfEls) {
      const radio = el.querySelector('input[type="radio"]');
      const num = Number(el.dataset.qStart || el.querySelector('.tf-question-number')?.textContent || radio?.name?.replace(/\D/g, ''));
      const text = cleanText(el.querySelector('.tf-question-text')?.textContent || '');
      questions.push({ num, type, text, options, answers: answerKey[num] || [] });
    }
    return { id: uid('g_'), heading: heading || formatRange(qStart, qEnd), instructions, wordLimit, type, optionBox, questions };
  }

  // 2) Matching Grid Table (@MINDLESS_WRITER `table.matching-table` with radio buttons)
  const matchTable = groupEl.querySelector('table.matching-table');
  if (matchTable) {
    const headers = [...matchTable.querySelectorAll('thead th')]
      .map((th) => cleanText(th.textContent))
      .filter(Boolean);

    for (const tr of matchTable.querySelectorAll('tbody tr')) {
      const firstRadio = tr.querySelector('input[type="radio"]');
      const num = Number((tr.id || firstRadio?.name || '').replace(/\D/g, ''));
      if (!num) continue;
      const stmtTd = tr.querySelector('td.statement') || tr.querySelector('td');
      let text = stmtTd ? cleanText(stmtTd.textContent) : '';
      text = text.replace(new RegExp(`^${num}\\s*[.)]?\\s+`), '');
      const rowOpts = [...tr.querySelectorAll('input[type="radio"]')].map((r) => r.value.trim()).filter(Boolean);
      const options = rowOpts.length ? rowOpts : headers;
      questions.push({ num, type: 'matching', text: text || `Question ${num}`, options, answers: answerKey[num] || [] });
    }
    if (questions.length) {
      return {
        id: uid('g_'),
        heading: heading || formatRange(questions[0].num, questions[questions.length - 1].num),
        instructions,
        wordLimit,
        type: 'matching',
        matchingStyle: 'grid',
        gridHeaders: headers.length ? headers : questions[0].options,
        optionBox,
        questions,
      };
    }
  }

  // 3) MCQ (supports BOTH `.multi-choice-question` AND `.q-item.mcq-item`, single radio OR multi-select checkbox)
  const mcqEls = [...groupEl.querySelectorAll('.multi-choice-question, .mcq-item')];
  if (mcqEls.length) {
    const hasCheckbox = !!groupEl.querySelector('input[type="checkbox"]');
    const type = hasCheckbox ? 'mcq_multi' : 'mcq';

    for (const el of mcqEls) {
      const firstInp = el.querySelector('input');
      const nameRange = (firstInp?.name || '').match(/(\d+)\s*[-–]\s*q?(\d+)/i);
      const idNum = Number((el.id || '').replace(/\D/g, ''));
      const start = Number(el.dataset.qStart) || (nameRange ? Number(nameRange[1]) : 0) || idNum || qStart;
      const end = Number(el.dataset.qEnd) || (nameRange ? Number(nameRange[2]) : start) || start;
      const stemEl = el.querySelector('p');
      let stem = stemEl ? cleanText(stemEl.textContent) : '';
      stem = stem.replace(new RegExp(`^${start}\\s*[.)]?\\s+`), '');

      const opts = [...el.querySelectorAll('.multi-choice-option label')].map((lbl, idx) => {
        const inp = lbl.querySelector('input');
        const val = inp ? inp.value.trim() : String.fromCharCode(65 + idx);
        let txt = cleanText(lbl.textContent);
        if (val) {
          const leadRe = new RegExp(`^${val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[.):]?\\s+`, 'i');
          txt = txt.replace(leadRe, '');
        }
        return { key: val, text: txt };
      });

      if (hasCheckbox && end > start) {
        const nums = [];
        const combinedAnswers = [];
        for (let n = start; n <= end; n++) {
          nums.push(n);
          if (answerKey[n]) combinedAnswers.push(...answerKey[n]);
        }
        questions.push({
          num: start,
          nums,
          chooseCount: nums.length,
          type: 'mcq_multi',
          text: stem,
          options: opts,
          answers: combinedAnswers,
        });
      } else {
        const num = start || Number(firstInp?.name?.replace(/\D/g, ''));
        questions.push({ num, type: 'mcq', text: stem, options: opts, answers: answerKey[num] || [] });
      }
    }
    return { id: uid('g_'), heading: heading || formatRange(qStart, qEnd), instructions, wordLimit, type, optionBox, questions };
  }

  // 4) Matching via <select> dropdowns
  const selectEls = [...groupEl.querySelectorAll('select')];
  if (selectEls.length) {
    for (const sel of selectEls) {
      const num = Number((sel.id || sel.name || '').replace(/\D/g, ''));
      const row = sel.closest('.matching-form-row, .paragraph-matching-question, .matching-question-item') || sel.parentElement;
      const lbl = row?.querySelector('label');
      let text = lbl ? cleanText(lbl.textContent) : '';
      text = text.replace(new RegExp(`^${num}\\s*[.)]?\\s+`), '');
      const opts = [...sel.querySelectorAll('option')].map((o) => o.value.trim()).filter(Boolean);
      questions.push({ num, type: 'matching', text: text || `Question ${num}`, options: opts, answers: answerKey[num] || [] });
    }
    return { id: uid('g_'), heading: heading || formatRange(qStart, qEnd), instructions, wordLimit, type: 'matching', optionBox, questions };
  }

  // 5) Table Completion (any <table> containing text inputs, e.g. .notes-table or plain <table>)
  const compTable = [...groupEl.querySelectorAll('table')].find((t) =>
    !t.classList.contains('match-list-table') &&
    !t.classList.contains('matching-table') &&
    t.querySelector('input[type="text"], input:not([type])'),
  );
  if (compTable) {
    const tClone = compTable.cloneNode(true);
    const seenNums = [];
    for (const inp of tClone.querySelectorAll('input[type="text"], input:not([type])')) {
      const num = Number((inp.id || inp.name || inp.placeholder || '').replace(/\D/g, ''));
      if (!num) continue;
      seenNums.push(num);
      inp.replaceWith(tClone.ownerDocument.createTextNode(`{{q${num}}}`));
    }

    const headers = [...tClone.querySelectorAll('thead th, thead td')].map((c) => cleanText(c.textContent));
    let bodyRows = [...tClone.querySelectorAll('tbody tr')];
    if (!bodyRows.length) {
      const allTrs = [...tClone.querySelectorAll('tr')];
      if (!headers.length && allTrs.length && allTrs[0].querySelector('th')) {
        headers.push(...[...allTrs[0].querySelectorAll('th, td')].map((c) => cleanText(c.textContent)));
        bodyRows = allTrs.slice(1);
      } else {
        bodyRows = allTrs;
      }
    }

    const rows = bodyRows.map((tr) =>
      [...tr.querySelectorAll('th, td')].map((td) => ({
        text: cleanText(td.textContent),
        bold: td.tagName === 'TH' || !!td.querySelector(':scope > strong, :scope > b') && cleanText(td.querySelector(':scope > strong, :scope > b').textContent) === cleanText(td.textContent),
      })),
    );

    for (const num of seenNums) {
      const cell = rows.flat().find((c) => c.text.includes(`{{q${num}}}`));
      const promptText = cell ? cell.text.replace(/\{\{q(\d+)\}\}/g, '_____ ($1)') : `Table blank ${num}`;
      questions.push({ num, type: 'completion', text: promptText, answers: answerKey[num] || [] });
    }

    return {
      id: uid('g_'),
      heading: heading || formatRange(seenNums[0], seenNums[seenNums.length - 1]),
      instructions,
      wordLimit,
      type: 'completion',
      optionBox,
      table: { headers, rows },
      questions,
    };
  }

  // 6) Notes / Summary / Sentence Completion (inline text inputs OR .drop-zone elements)
  const textInputs = [...groupEl.querySelectorAll('input[type="text"], input:not([type]), .drop-zone')];
  if (textInputs.length) {
    const clone = groupEl.cloneNode(true);
    // Collect any drag-and-drop word bank items before stripping them
    let effectiveOptionBox = optionBox;
    const dragItems = [...clone.querySelectorAll('.drag-item')];
    if (dragItems.length && !effectiveOptionBox) {
      effectiveOptionBox = {
        title: 'Word Bank',
        items: dragItems.map((d) => ({
          key: cleanText(d.dataset.value || ''),
          text: cleanText(d.textContent),
        })),
      };
      clone.querySelectorAll('.drag-item, .drag-bank, .word-bank, .drag-options').forEach((n) => n.remove());
    }
    clone.querySelectorAll('.question-prompt, .q-group-header, .q-instruction, .example-box, table.match-list-table, script, style').forEach((n) => n.remove());

    const seenNums = [];
    for (const inp of clone.querySelectorAll('input[type="text"], input:not([type]), .drop-zone')) {
      const num = Number((inp.id || inp.name || inp.dataset.qStart || inp.placeholder || inp.textContent || '').replace(/\D/g, ''));
      if (!num) continue;
      seenNums.push(num);
      inp.replaceWith(clone.ownerDocument.createTextNode(`{{q${num}}}`));
    }

    const blocks = [];
    const candidates = [...clone.querySelectorAll('p, li, h4, h5')].filter((el) => !el.querySelector('p, li'));
    for (const node of candidates) {
      node.querySelectorAll('br').forEach((br) => br.replaceWith(clone.ownerDocument.createTextNode('\n')));
      const raw = node.textContent.replace(/\u00a0/g, ' ');
      const lines = raw.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const isBullet = node.tagName === 'LI';
      const isTitle = node.classList.contains('summary-title') || node.tagName === 'H4';
      const isSubhead = node.classList.contains('notes-heading') || node.tagName === 'H5';

      for (const line of lines) {
        if (isTitle) blocks.push({ type: 'title', text: line, heading: true });
        else if (isSubhead) blocks.push({ type: 'heading', text: line, heading: true });
        else if (isBullet) blocks.push({ type: 'bullet', text: line, heading: false });
        else {
          const autoHeading = !/\{\{q\d+\}\}/.test(line) && line.length < 85;
          blocks.push({ type: autoHeading ? 'title' : 'paragraph', text: line, heading: autoHeading });
        }
      }
    }

    // Safety net: ensure every seenNum appears in at least one block
    const joined = blocks.map((b) => b.text).join('\n');
    const missing = seenNums.filter((n) => !joined.includes(`{{q${n}}}`));
    if (missing.length) {
      const fallbackText = cleanText(clone.textContent);
      if (fallbackText) blocks.push({ type: 'paragraph', text: fallbackText, heading: false });
    }

    for (const num of seenNums) {
      const block = blocks.find((b) => b.text.includes(`{{q${num}}}`));
      const promptText = block ? block.text.replace(/\{\{q(\d+)\}\}/g, '_____ ($1)') : `Blank ${num}`;
      questions.push({ num, type: 'completion', text: promptText, answers: answerKey[num] || [] });
    }

    return {
      id: uid('g_'),
      heading: heading || formatRange(seenNums[0], seenNums[seenNums.length - 1]),
      instructions,
      wordLimit,
      type: 'completion',
      optionBox: effectiveOptionBox,
      blocks,
      questions,
    };
  }

  return null;
}

// Pure DOM parser (accepts Document so it can be unit-tested or run in browser)
export function parseReadingDocument(doc, htmlText, filename = 'Imported Test.html') {
  doc.querySelectorAll('script, iframe, object, embed, .telegram-link, a[href*="t.me"]').forEach((n) => n.remove());

  const answerKey = extractAnswerKey(htmlText);

  // Detect passages across BOTH Full CDI (.reading-passage, #passage-text-N) AND @MINDLESS_WRITER (.passage-set, #passage-N)
  let passageEls = [...doc.querySelectorAll('.reading-passage, .passage-set')];
  if (!passageEls.length) {
    passageEls = [1, 2, 3]
      .map((n) => doc.getElementById(`passage-text-${n}`) || doc.getElementById(`passage-${n}`))
      .filter(Boolean);
  }
  const passages = passageEls.map((el, i) => parsePassage(el, i));

  // Detect question sets
  let qSetEls = [...doc.querySelectorAll('.question-set')];
  if (!qSetEls.length) {
    qSetEls = [1, 2, 3].map((n) => doc.getElementById(`questions-${n}`)).filter(Boolean);
  }

  const rawParts = passages.map((passage, idx) => {
    const qSet = qSetEls[idx];
    const groups = [];
    if (qSet) {
      const groupEls = [...qSet.querySelectorAll('.question, .q-group')];
      for (const gEl of groupEls) {
        const parsed = parseQuestionGroup(gEl, answerKey);
        if (parsed && parsed.questions.length) groups.push(parsed);
      }
    }
    return { ...passage, groups };
  });

  // Drop empty part slots (common in single-passage CDI files that keep #passage-1..3 with 2 empty)
  const parts = rawParts
    .filter((p) => p.paragraphs.length > 0 || p.groups.length > 0)
    .map((p, i) => ({ ...p, part: i + 1 }));

  const allQuestions = [];
  for (const part of parts) {
    for (const g of part.groups) {
      for (const q of g.questions) {
        if (q.nums) {
          for (const n of q.nums) allQuestions.push({ num: n, q, part: part.part });
        } else {
          allQuestions.push({ num: q.num, q, part: part.part });
        }
      }
    }
  }

  const missingAnswers = [];
  for (const item of allQuestions) {
    if (!item.q.answers || !item.q.answers.length) missingAnswers.push(item.num);
  }

  const cleanName = filename.replace(/\.html?$/i, '').replace(/[_-]+/g, ' ').trim();
  const title = parts[0]?.title && parts.length === 1
    ? parts[0].title
    : parts.length
      ? `${cleanName} — ${parts.map((p) => p.title.split(':')[0].trim()).filter(Boolean).slice(0, 2).join(' / ')}`
      : cleanName;

  return {
    id: uid('test_'),
    title: title.slice(0, 110),
    sourceFile: filename,
    kind: 'academic',
    difficulty: 'Medium',
    tags: [],
    rating: 0,
    createdAt: Date.now(),
    parts,
    totalQuestions: allQuestions.length,
    missingAnswers: [...new Set(missingAnswers)].sort((a, b) => a - b),
  };
}

export function parseReadingHTML(htmlText, filename = 'Imported Test.html') {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  return parseReadingDocument(doc, htmlText, filename);
}

// Upgraded Multi-AI Fallback Parser (preserves tables, bulleted notes with inline {{qN}}, and {key,text} MCQ options!)
export async function parseWithAIFallback(htmlText, filename) {
  if (!(await hasAI())) throw new Error('NO_KEY');
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  doc.querySelectorAll('script, style, link, meta, svg, iframe, .telegram-link, .t-qmark, .t-note').forEach((n) => n.remove());

  // Replace text inputs with {{qN}} BEFORE extracting text so AI sees exact inline blank locations!
  for (const inp of doc.querySelectorAll('input[type="text"], input:not([type])')) {
    const num = (inp.id || inp.name || inp.placeholder || '').replace(/\D/g, '');
    if (num) inp.replaceWith(doc.createTextNode(` {{q${num}}} `));
  }
  const text = doc.body.textContent.replace(/\s+/g, ' ').trim().slice(0, 38000);
  const answerKey = extractAnswerKey(htmlText);

  const { result: out } = await askAI(`Extract an IELTS Reading test from this text into strict JSON:
{
  "title": "short test title",
  "parts": [
    {
      "part": 1,
      "title": "passage title",
      "paragraphs": [{"label": "A or empty", "text": "paragraph text", "heading": false}],
      "groups": [
        {
          "heading": "Questions 1-6",
          "instructions": "instruction text",
          "wordLimit": "e.g. NO MORE THAN TWO WORDS or empty",
          "type": "tfng|ynng|mcq|mcq_multi|matching|completion",
          "table": { "headers": ["Col 1", "Col 2"], "rows": [["cell text with {{q7}} inline", "cell 2"]] },
          "blocks": [{"type": "title|heading|bullet|paragraph", "text": "sentence with {{q10}} INLINE where the blank goes"}],
          "questions": [
            {
              "num": 1,
              "nums": [20, 21],
              "chooseCount": 2,
              "type": "tfng|ynng|mcq|mcq_multi|matching|completion",
              "text": "question stem",
              "options": [{"key": "A", "text": "option text"}],
              "answers": ["TRUE"]
            }
          ]
        }
      ]
    }
  ]
}
CRITICAL RULES:
- For table completion, ALWAYS populate "table" with "headers" and "rows", keeping {{qN}} inline inside the exact cell. Omit "table" for non-table groups.
- For notes/summary completion, ALWAYS populate "blocks" using type "title", "heading", "bullet", or "paragraph", keeping {{qN}} EXACTLY inline in the sentence (NEVER write [10] or put blanks at the end).
- For MCQ and mcq_multi, EVERY option MUST be an object {"key": "A", "text": "full option wording"}.
- For "Choose TWO letters", use type "mcq_multi" with "nums": [20, 21], "chooseCount": 2.
Known answer key: ${JSON.stringify(answerKey)}
Text:
"""${text}"""`);

  const parts = (out.parts || []).map((p, i) => ({
    part: p.part || i + 1,
    title: p.title || `Passage ${i + 1}`,
    paragraphs: p.paragraphs || [],
    groups: (p.groups || []).map((g) => {
      const qs = (g.questions || []).map((q) => {
        const isMulti = q.type === 'mcq_multi' || g.type === 'mcq_multi' || (Array.isArray(q.nums) && q.nums.length > 1);
        const type = isMulti ? 'mcq_multi' : (q.type || g.type || 'completion');
        let options = q.options;
        if (type === 'mcq' || type === 'mcq_multi') {
          options = (q.options || []).map((o, idx) => normalizeOption(o, idx));
        } else if (type === 'tfng') {
          options = ['TRUE', 'FALSE', 'NOT GIVEN'];
        } else if (type === 'ynng') {
          options = ['YES', 'NO', 'NOT GIVEN'];
        }
        return {
          ...q,
          type,
          options,
          answers: q.answers?.length ? q.answers : (answerKey[q.num] || []),
        };
      });

      const qNums = qs.map((q) => q.num);
      let table = null;
      if (g.table?.rows?.length) {
        table = {
          headers: g.table.headers || [],
          rows: g.table.rows.map((r) =>
            (Array.isArray(r) ? r : []).map((cell) => {
              const raw = typeof cell === 'string' ? cell : (cell?.text || '');
              return { text: normalizeBlankTokens(raw, qNums), bold: Boolean(cell?.bold) };
            }),
          ),
        };
      }

      let blocks;
      if (!table && (g.type === 'completion' || qs.some((q) => q.type === 'completion'))) {
        if (g.blocks?.length) {
          blocks = g.blocks.map((b) => ({
            type: b.type || (b.heading ? 'heading' : 'paragraph'),
            heading: b.type === 'title' || b.type === 'heading' || !!b.heading,
            text: normalizeBlankTokens(b.text, qNums),
          }));
        } else {
          blocks = qs.map((q) => {
            const cleaned = normalizeBlankTokens(q.text, [q.num]);
            return {
              type: 'bullet',
              heading: false,
              text: cleaned.includes(`{{q${q.num}}}`) ? cleaned : `${cleaned} {{q${q.num}}}`,
            };
          });
        }
      }

      return {
        id: uid('g_'),
        heading: g.heading || 'Questions',
        instructions: g.instructions || '',
        wordLimit: g.wordLimit || extractWordLimit(g.instructions || ''),
        type: g.type || qs[0]?.type || 'completion',
        optionBox: g.optionBox || null,
        table,
        blocks,
        questions: qs,
      };
    }),
  }));

  const total = parts.reduce((acc, p) => acc + p.groups.reduce((a, g) => a + (g.questions || []).reduce((s, q) => s + (q.nums ? q.nums.length : 1), 0), 0), 0);
  return {
    id: uid('test_'),
    title: out.title || filename.replace(/\.html?$/i, ''),
    sourceFile: filename,
    kind: 'academic',
    difficulty: 'Medium',
    tags: [],
    rating: 0,
    createdAt: Date.now(),
    parts,
    totalQuestions: total,
    missingAnswers: [],
  };
}
