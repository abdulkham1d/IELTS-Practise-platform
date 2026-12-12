// Tiny IndexedDB wrapper with transparent Supabase Cloud Sync when signed in.
import { cloudUpsert, cloudDelete } from './auth.js';

const DB_NAME = 'reading-room';
const DB_VERSION = 1;
const STORES = {
  tests: 'id',        // imported tests (normalised JSON)
  attempts: 'id',     // finished or in-progress attempts
  vocab: 'id',        // saved word cards
  marks: 'id',        // highlights + notes (id = testId)
  cache: 'key',       // AI / dictionary cache
  mistakes: 'id',     // mistake journal
  settings: 'key',    // key/value settings
};

let dbPromise = null;
function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const database = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!database.objectStoreNames.contains(name)) database.createObjectStore(name, { keyPath });
      }
    };
    req.onsuccess = () => {
      const database = req.result;
      database.onversionchange = () => {
        database.close();
        dbPromise = null;
      };
      resolve(database);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const database = await open();
  return new Promise((resolve, reject) => {
    const t = database.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; }).catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const db = {
  get: (store, key) => tx(store, 'readonly', (s) => wrap(s.get(key))),
  all: (store) => tx(store, 'readonly', (s) => wrap(s.getAll())),
  getAll: (store) => tx(store, 'readonly', (s) => wrap(s.getAll())),
  putLocal: (store, value) => tx(store, 'readwrite', (s) => wrap(s.put(value))),
  delLocal: (store, key) => tx(store, 'readwrite', (s) => wrap(s.delete(key))),
  put: async (store, value) => {
    const r = await tx(store, 'readwrite', (s) => wrap(s.put(value)));
    Promise.resolve(cloudUpsert(store, value)).catch(() => {});
    return r;
  },
  del: async (store, key) => {
    const r = await tx(store, 'readwrite', (s) => wrap(s.delete(key)));
    Promise.resolve(cloudDelete(store, key)).catch(() => {});
    return r;
  },
  clear: (store) => tx(store, 'readwrite', (s) => wrap(s.clear())),
};

export const PROVIDER_DEFAULTS = {
  deepseek: {
    label: 'DeepSeek',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    placeholder: 'sk-...',
    hint: 'Fast, low-cost, high accuracy for IELTS context meanings & paraphrase maps.',
    needsKey: true,
  },
  gemini: {
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'],
    placeholder: 'AIza...',
    hint: 'Generous free tier via Google AI Studio.',
    needsKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    model: 'deepseek/deepseek-chat-v3-0324:free',
    models: [
      'deepseek/deepseek-chat-v3-0324:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemini-2.0-flash-exp:free',
      'deepseek/deepseek-chat',
    ],
    placeholder: 'sk-or-v1-...',
    hint: 'One key for DeepSeek, Llama, Claude, and Gemini (includes free models).',
    needsKey: true,
  },
  groq: {
    label: 'Groq',
    model: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    placeholder: 'gsk_...',
    hint: 'Sub-second responses with a free developer tier.',
    needsKey: true,
  },
  openai: {
    label: 'OpenAI',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o'],
    placeholder: 'sk-...',
    hint: 'Reliable GPT-4o mini / GPT-4o.',
    needsKey: true,
  },
  ollama: {
    label: 'Ollama (Local / Offline)',
    model: 'llama3.1',
    models: ['llama3.1', 'qwen2.5', 'mistral', 'gemma2'],
    placeholder: '(no key needed)',
    baseUrl: 'http://127.0.0.1:11434/v1/chat/completions',
    hint: 'Runs 100% offline on your own computer if Ollama is running.',
    needsKey: false,
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    model: 'deepseek-chat',
    models: [],
    placeholder: 'API key (if required)',
    baseUrl: 'https://api.example.com/v1/chat/completions',
    hint: 'Any OpenAI-compatible /v1/chat/completions endpoint.',
    needsKey: false,
  },
};

const DEFAULTS = {
  aiProvider: 'deepseek',
  aiFallback: true,
  providers: {
    deepseek: { apiKey: '', model: 'deepseek-chat' },
    gemini: { apiKey: '', model: 'gemini-2.5-flash' },
    openrouter: { apiKey: '', model: 'deepseek/deepseek-chat-v3-0324:free' },
    groq: { apiKey: '', model: 'llama-3.3-70b-versatile' },
    openai: { apiKey: '', model: 'gpt-4o-mini' },
    ollama: { apiKey: '', model: 'llama3.1', baseUrl: 'http://127.0.0.1:11434/v1/chat/completions', enabled: false },
    custom: { apiKey: '', model: '', baseUrl: '' },
  },
  maxViolations: 3,
  appTheme: 'dark',        // dark | light
  examFontSize: 16,
  examTheme: 'standard',   // standard | dark | yellow
  dailyWords: 10,
  dailyPassages: 1,
};

export async function getSettings() {
  const rows = await db.all('settings');
  const out = structuredClone(DEFAULTS);
  const map = {};
  for (const r of rows) map[r.key] = r.value;

  for (const [k, v] of Object.entries(map)) {
    if (k === 'providers' && v && typeof v === 'object') {
      for (const [pid, pcfg] of Object.entries(v)) {
        out.providers[pid] = { ...(out.providers[pid] || {}), ...pcfg };
      }
    } else if (k !== 'geminiKey' && k !== 'geminiModel') {
      out[k] = v;
    }
  }

  // Seamless migration from v1 geminiKey setting
  if (map.geminiKey && !out.providers.gemini.apiKey) {
    out.providers.gemini.apiKey = map.geminiKey;
    if (!out.providers.deepseek.apiKey) out.aiProvider = 'gemini';
  }
  return out;
}

export const setSetting = (key, value) => db.put('settings', { key, value });

// Full backup / restore (strips API keys on export for safety)
export async function exportAll() {
  const out = {};
  for (const name of Object.keys(STORES)) out[name] = await db.all(name);
  out.settings = out.settings
    .filter((r) => r.key !== 'geminiKey')
    .map((r) => {
      if (r.key !== 'providers') return r;
      const clean = {};
      for (const [pid, cfg] of Object.entries(r.value || {})) {
        clean[pid] = { ...cfg, apiKey: '' };
      }
      return { key: 'providers', value: clean };
    });
  return out;
}

export async function importAll(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid backup data.');
  }
  for (const name of Object.keys(STORES)) {
    if (!Array.isArray(data[name])) continue;
    for (const row of data[name]) {
      if (row && typeof row === 'object') {
        await db.put(name, row);
      }
    }
  }
}
