// Multi-AI Provider Hub + Smart Dictionary Engine.
// Routes through local /api/ai proxy (zero CORS) supporting DeepSeek, Gemini, OpenRouter, Groq, OpenAI, Ollama & Custom.
// Automatic fallback chain + permanent IndexedDB cache + offline-friendly dictionary sense matcher.
import { db, getSettings, PROVIDER_DEFAULTS } from './db.js';
import { hash, lemma } from './util.js';
import { getRuntimeConfig } from './auth.js';

const cacheGet = async (key) => (await db.get('cache', key))?.value;
const cachePut = (key, value) => db.put('cache', { key, value, at: Date.now() });

// Build ordered list of configured providers (user keys first, then any server-sponsored Vercel env providers)
export async function getConfiguredProviders() {
  const s = await getSettings();
  const serverList = getRuntimeConfig().serverProviders || [];
  const order = [s.aiProvider, ...Object.keys(PROVIDER_DEFAULTS).filter((p) => p !== s.aiProvider)];
  const ready = [];
  for (const pid of order) {
    const cfg = s.providers?.[pid];
    if (!cfg) continue;
    const def = PROVIDER_DEFAULTS[pid];
    if (!def) continue;
    if (pid === 'ollama') {
      if (cfg.enabled) ready.push({ id: pid, ...cfg, label: def.label });
    } else if (pid === 'custom') {
      if (cfg.baseUrl?.trim() && cfg.model?.trim()) ready.push({ id: pid, ...cfg, label: def.label });
    } else if (cfg.apiKey?.trim()) {
      ready.push({ id: pid, ...cfg, label: def.label });
    } else if (serverList.includes(pid)) {
      ready.push({ id: pid, ...cfg, apiKey: '', label: `${def.label} (Server)`, serverManaged: true });
    }
  }
  return { primary: s.aiProvider, fallback: s.aiFallback !== false, ready };
}

export async function hasAI() {
  const { ready } = await getConfiguredProviders();
  return ready.length > 0;
}

export async function getActiveProviderLabel() {
  const { ready } = await getConfiguredProviders();
  if (!ready.length) return 'Dictionary Mode';
  return ready[0].label;
}

function parseAIJson(text) {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(cleaned); } catch {
    const m = cleaned.match(/[\[{][\s\S]*[\]}]/);
    if (m) return JSON.parse(m[0]);
    throw new Error('AI returned non-JSON output');
  }
}

// Call a specific provider through /api/ai
export async function callProvider(provider, cfg, prompt, { json = true, temperature = 0.2 } = {}) {
  const res = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider,
      apiKey: cfg.apiKey || '',
      model: cfg.model || PROVIDER_DEFAULTS[provider]?.model || '',
      baseUrl: cfg.baseUrl || PROVIDER_DEFAULTS[provider]?.baseUrl || '',
      prompt,
      json,
      temperature,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${provider} HTTP ${res.status}`);
  return {
    result: json ? parseAIJson(data.text) : data.text,
    provider: data.provider || provider,
    model: data.model || cfg.model,
  };
}

// Smart AI call with automatic fallback across configured providers
export async function askAI(prompt, opts = {}) {
  const { ready, fallback } = await getConfiguredProviders();
  if (!ready.length) throw new Error('NO_KEY');

  const candidates = fallback ? ready : [ready[0]];
  const errors = [];
  for (const p of candidates) {
    try {
      const res = await callProvider(p.id, p, prompt, opts);
      return res;
    } catch (err) {
      errors.push(`${p.label}: ${err.message}`);
    }
  }
  throw new Error(errors.join(' | '));
}

// Backward-compatible alias
export async function gemini(prompt, opts = {}) {
  const { result } = await askAI(prompt, opts);
  return result;
}

// ---- Free Dictionary (tries exact word, then base/lemmatized form) ------
async function fetchDictWord(w) {
  try {
    const res = await fetch(`/api/dict?word=${encodeURIComponent(w)}`);
    if (!res.ok) return undefined;
    const payload = await res.json();
    const list = Array.isArray(payload) ? payload : payload?.entries;
    const e = Array.isArray(list) ? list[0] : null;
    if (!e || !e.meanings?.length) return null;
    return {
      word: e.word || w,
      ipa: e.phonetic || e.phonetics?.find((p) => p.text)?.text || '',
      audio: e.phonetics?.find((p) => p.audio)?.audio || '',
      meanings: (e.meanings || []).slice(0, 4).map((m) => ({
        pos: m.partOfSpeech,
        defs: m.definitions.slice(0, 3).map((d) => d.definition),
        example: m.definitions.find((d) => d.example)?.example || '',
      })),
      synonyms: [...new Set((e.meanings || []).flatMap((m) => [
        ...(m.synonyms || []),
        ...m.definitions.flatMap((d) => d.synonyms || []),
      ]))].slice(0, 8),
    };
  } catch {
    return undefined;
  }
}

export async function dictionary(word) {
  const clean = String(word || '').toLowerCase().replace(/[^a-z'-]/g, '');
  if (!clean) return null;
  const key = 'dict:' + clean;
  const hit = await cacheGet(key);
  if (hit !== undefined) return hit;

  let out = await fetchDictWord(clean);
  if (out === null) {
    // Try lemmatized base forms (e.g. "studied" -> "study", "running" -> "run", "persuaders" -> "persuader")
    const guesses = [...new Set([
      lemma(clean),
      clean.replace(/ed$/, ''),
      clean.replace(/ed$/, 'e'),
      clean.replace(/ied$/, 'y'),
      clean.replace(/ing$/, ''),
      clean.replace(/ing$/, 'e'),
      clean.replace(/ly$/, ''),
    ])].filter((g) => g && g.length >= 3 && g !== clean);
    for (const g of guesses) {
      const attempt = await fetchDictWord(g);
      if (attempt) { out = attempt; break; }
    }
  }

  if (out === undefined) return null; // network error: do not cache
  const final = out || { word: clean, ipa: '', audio: '', meanings: [], synonyms: [] };
  await cachePut(key, final);
  return final;
}

// Local context sense matcher (works with ZERO API keys!)
// Scores dictionary definitions against words in the sentence to highlight the closest fit.
export function matchLocalContextSense(dictData, sentence) {
  if (!dictData?.meanings?.length) return '';
  const sentWords = new Set((sentence.toLowerCase().match(/[a-z]{4,}/g) || []));
  let best = { score: -1, text: '' };
  for (const m of dictData.meanings) {
    for (const def of m.defs || []) {
      const defWords = def.toLowerCase().match(/[a-z]{4,}/g) || [];
      let score = 0;
      for (const dw of defWords) if (sentWords.has(dw)) score += 2;
      if (m.example) {
        const exWords = m.example.toLowerCase().match(/[a-z]{4,}/g) || [];
        for (const ew of exWords) if (sentWords.has(ew)) score += 1;
      }
      if (score > best.score) best = { score, text: `(${m.pos}) ${def}` };
    }
  }
  return best.text || `(${dictData.meanings[0].pos}) ${dictData.meanings[0].defs[0] || ''}`;
}

// ---- Word in exact context (English-only) -------------------------------
export async function wordInContext(word, sentence) {
  const key = 'ctx:' + lemma(word) + ':' + hash(sentence);
  const hit = await cacheGet(key);
  if (hit) return hit;

  const prompt = `You are an IELTS Reading teacher helping a B1-B2 learner understand an academic passage in pure English (NO foreign translation).
Word or phrase: "${word}"
Exact sentence: "${sentence}"

Return valid JSON with exactly these keys:
{
  "base": "dictionary base form of the word",
  "pos": "part of speech AS USED in this sentence",
  "ipa": "IPA pronunciation",
  "cefr": "A1|A2|B1|B2|C1|C2",
  "original": [
    {"pos": "part of speech", "meaning": "general dictionary meaning in very simple English (max 15 words)"}
  ],
  "context": "what the word means in THIS exact sentence, in crystal-clear simple English (max 24 words)",
  "simple": "the whole sentence rewritten in very simple everyday English",
  "synonyms": ["3 to 5 IELTS-style synonyms or paraphrases that fit THIS meaning"],
  "phrase": "if the word is part of a fixed phrase or collocation in this sentence (e.g. 'give rise to'), write that phrase, else empty string"
}
Provide 1 to 3 items in "original". Use only clear, simple English.`;

  const { result, provider } = await askAI(prompt);
  result.word = word;
  result.provider = provider;
  await cachePut(key, result);
  return result;
}

// Extra IELTS examples, word family & collocations for saved vocabulary cards
export async function vocabExtras(word, contextMeaning) {
  const key = 'vx:' + lemma(word) + ':' + hash(contextMeaning || '');
  const hit = await cacheGet(key);
  if (hit) return hit;

  const { result } = await askAI(`Word: "${word}". Meaning: "${contextMeaning}".
Return JSON:
{
  "examples": ["3 natural IELTS-style example sentences using this word in this exact meaning (topics: environment, technology, education, health, society)"],
  "family": ["word family forms with POS, e.g. 'analysis (n)', 'analytical (adj)'"],
  "collocations": ["4 common academic collocations with this word"]
}
Simple, natural English only.`);
  await cachePut(key, result);
  return result;
}

// Break a complex academic sentence into simple clauses
export async function explainSentence(sentence) {
  const key = 'sent:' + hash(sentence);
  const hit = await cacheGet(key);
  if (hit) return hit;

  const { result, provider } = await askAI(`Help an IELTS learner understand this academic sentence in simple English:
"${sentence}"
Return JSON:
{
  "simple": "the entire sentence rewritten in very simple English",
  "parts": [
    {"text": "a clause or phrase from the original sentence", "role": "grammar role in 2-5 words (e.g. 'main clause', 'contrast', 'reason')", "meaning": "plain English meaning"}
  ],
  "grammar": "1-2 short sentences explaining the grammar structure that makes it tricky",
  "keywords": ["3-5 difficult words in the sentence"]
}`);
  result.provider = provider;
  await cachePut(key, result);
  return result;
}

// Explain why an answer is right/wrong + exact passage evidence + paraphrase map
export async function explainAnswer({ question, instructions, correct, given, passage }) {
  const key = 'why:' + hash(question + '|' + correct + '|' + given + '|' + passage.slice(0, 400));
  const hit = await cacheGet(key);
  if (hit) return hit;

  const { result, provider } = await askAI(`You are an IELTS Reading examiner explaining an answer in clear, simple English.
Instructions: ${instructions}
Question: ${question}
Correct answer: ${correct}
Student's answer: ${given || '(blank)'}
Passage:
"""${passage}"""

Return JSON:
{
  "evidence": "copy the EXACT sentence(s) word-for-word from the passage that prove the answer (for NOT GIVEN: copy the closest related sentence)",
  "why": "clear explanation in simple English (max 65 words). If the student was wrong, explain the exact IELTS trap.",
  "paraphrases": [{"question": "words from the question", "passage": "matching synonym/paraphrase in the passage"}],
  "tip": "one practical strategy tip for this question type"
}`);
  result.provider = provider;
  await cachePut(key, result);
  return result;
}

// Full-passage Paraphrase Map for Smart Review
export async function generatePassageParaphrases(passage, questionsList) {
  const key = 'pmap:' + hash(passage.slice(0, 500) + '|' + questionsList.map((q) => q.num).join(','));
  const hit = await cacheGet(key);
  if (hit) return hit;

  const qLines = questionsList.slice(0, 15).map((q) => `Q${q.num}: ${q.text} [Answer: ${q.expectedDisplay}]`).join('\n');
  const { result } = await askAI(`You are an IELTS Reading coach. Identify the 6 to 10 most important synonym/paraphrase pairs between these questions and the passage.
Questions:
${qLines}

Passage:
"""${passage.slice(0, 9000)}"""

Return JSON:
{
  "pairs": [
    {"qNum": 1, "questionPhrase": "words in question", "passagePhrase": "matching words in passage", "note": "short 6-10 word note on how IELTS disguised it"}
  ]
}`);
  await cachePut(key, result);
  return result;
}

// Difficulty heatmap tags
export async function tagDifficulty(text) {
  const key = 'cefr:' + hash(text);
  const hit = await cacheGet(key);
  if (hit) return hit;

  const { result } = await askAI(`From this academic IELTS passage, list every vocabulary word that is CEFR level B2, C1, or C2 (skip proper names and numbers).
Return JSON: {"words": [{"w": "word lowercase", "l": "B2|C1|C2"}]}
Passage:
"""${text.slice(0, 12000)}"""`);
  const map = {};
  for (const x of result.words || []) if (x.w) map[x.w.toLowerCase()] = x.l;
  await cachePut(key, map);
  return map;
}

// Heuristic difficulty fallback when offline/no key
const COMMON = new Set('the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is was are were been has had did said made such more many much very those through between during before under while where why each own same both few may might must should shall'.split(' '));
export function heuristicLevel(word) {
  const w = word.toLowerCase();
  if (COMMON.has(w) || w.length < 7) return null;
  if (w.length >= 11) return 'C1';
  return 'B2';
}

// Browser pronunciation (works 100% offline)
export function speak(text) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-GB';
    u.rate = 0.92;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch { /* no speech synthesis */ }
}
