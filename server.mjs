// Reading Room: zero-dependency local server + zero-CORS Multi-AI Proxy.
// Supports: DeepSeek, Google Gemini, OpenRouter, Groq, OpenAI, Ollama (local), and Custom OpenAI-compatible endpoints.
// Run: node server.mjs   (or double-click start.bat)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const startPort = Number(process.env.PORT) || 5180;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const ROUTE_MAP = {
  '/': '/index.html',
  '/dashboard': '/dashboard/index.html',
  '/dashboard/reading': '/dashboard/reading/index.html',
  '/auth': '/auth/index.html',
  '/auth/reset': '/auth/index.html',
  '/auth/callback': '/auth/index.html',
  '/login': '/auth/index.html',
  '/register': '/auth/index.html',
  '/privacy': '/privacy/index.html',
  '/terms': '/terms/index.html',
};

function safeResolve(relPath) {
  if (!relPath || relPath.includes('\0')) return null;
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const target = resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

async function sendFile(res, filePath, status = 200, isHead = false) {
  const body = await readFile(filePath);
  res.writeHead(status, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(isHead ? undefined : body);
}

async function send404(res, isHead = false) {
  const notFoundFile = safeResolve('/404.html');
  if (notFoundFile) {
    const info = await stat(notFoundFile).catch(() => null);
    if (info?.isFile()) {
      return await sendFile(res, notFoundFile, 404, isHead);
    }
  }
  const fallback = Buffer.from('404 Not Found', 'utf8');
  res.writeHead(404, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': fallback.length,
    'Cache-Control': 'no-cache',
  });
  res.end(isHead ? undefined : fallback);
}

const PROVIDER_URLS = {
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  ollama: 'http://127.0.0.1:11434/v1/chat/completions',
};

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

// Forward AI request to any supported provider (eliminates browser CORS issues)
async function handleAI(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJSON(res, 400, { error: 'Invalid JSON body' });
  }

  const { provider, apiKey, model, baseUrl, prompt, json = true, temperature = 0.2 } = body;
  if (!provider || !prompt) return sendJSON(res, 400, { error: 'Missing provider or prompt' });

  try {
    if (provider === 'gemini') {
      if (!apiKey) return sendJSON(res, 400, { error: 'Missing Gemini API key' });
      const mdl = (model || 'gemini-2.5-flash').trim();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature,
            ...(json ? { responseMimeType: 'application/json' } : {}),
          },
        }),
      });
      const raw = await upstream.text();
      if (!upstream.ok) return sendJSON(res, upstream.status, { error: `Gemini (${upstream.status}): ${raw.slice(0, 300)}` });
      const data = JSON.parse(raw);
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      return sendJSON(res, 200, { text, provider: 'gemini', model: mdl });
    }

    // OpenAI-compatible providers: DeepSeek, OpenAI, OpenRouter, Groq, Ollama, Custom
    const endpoint = provider === 'custom'
      ? (baseUrl || '').trim()
      : (baseUrl?.trim() || PROVIDER_URLS[provider]);
    if (!endpoint) return sendJSON(res, 400, { error: `Unknown provider or missing base URL: ${provider}` });

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'http://localhost:5173';
      headers['X-Title'] = 'Reading Room IELTS Lab';
    }

    const payload = {
      model: model || 'deepseek-chat',
      temperature,
      messages: [
        {
          role: 'system',
          content: json
            ? 'You are a precise IELTS Reading specialist. Always reply with valid JSON only, with no markdown fences or extra commentary.'
            : 'You are a helpful IELTS Reading specialist.',
        },
        { role: 'user', content: prompt },
      ],
    };

    // DeepSeek, OpenAI, and Groq support response_format json_object
    if (json && ['deepseek', 'openai', 'groq'].includes(provider) && !String(model).includes('reasoner')) {
      payload.response_format = { type: 'json_object' };
    }

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const raw = await upstream.text();
    if (!upstream.ok) {
      return sendJSON(res, upstream.status, { error: `${provider} (${upstream.status}): ${raw.slice(0, 300)}` });
    }
    const data = JSON.parse(raw);
    const text = data?.choices?.[0]?.message?.content || '';
    return sendJSON(res, 200, { text, provider, model: payload.model });
  } catch (err) {
    return sendJSON(res, 502, { error: `${provider} network error: ${err.message}` });
  }
}

// Proxy dictionaryapi.dev with automatic Datamuse fallback (always returns HTTP 200 so DevTools stays clean)
async function handleDict(req, res, urlObj) {
  const word = (urlObj.searchParams.get('word') || '').trim().toLowerCase();
  if (!word) return sendJSON(res, 200, { found: false, entries: [] });

  // 1) Try Free Dictionary API
  try {
    const upstream = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
    if (upstream.ok) {
      const data = await upstream.json();
      if (Array.isArray(data) && data[0]?.meanings?.length) {
        return sendJSON(res, 200, { found: true, source: 'dictionaryapi', entries: data });
      }
    }
  } catch { /* fall through to Datamuse */ }

  // 2) Fallback: Datamuse API (free, no key, broad coverage including plurals & academic terms)
  try {
    const dm = await fetch(`https://api.datamuse.com/words?sp=${encodeURIComponent(word)}&md=d&max=3`);
    if (dm.ok) {
      const list = await dm.json();
      const match = (list || []).find((x) => x.word?.toLowerCase() === word && Array.isArray(x.defs) && x.defs.length)
        || (list || []).find((x) => Array.isArray(x.defs) && x.defs.length);
      if (match) {
        const posMap = { n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', u: 'word' };
        const grouped = {};
        for (const raw of match.defs.slice(0, 6)) {
          const [p, def] = raw.split('\t');
          const pos = posMap[p] || 'word';
          grouped[pos] = grouped[pos] || [];
          if (def) grouped[pos].push({ definition: def.trim() });
        }
        const meanings = Object.entries(grouped).map(([partOfSpeech, definitions]) => ({ partOfSpeech, definitions }));
        if (meanings.length) {
          return sendJSON(res, 200, {
            found: true,
            source: 'datamuse',
            entries: [{ word: match.word, phonetic: '', phonetics: [], meanings }],
          });
        }
      }
    }
  } catch { /* offline */ }

  return sendJSON(res, 200, { found: false, entries: [] });
}

const server = createServer(async (req, res) => {
  try {
    const rawUrl = req.url || '/';
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      res.writeHead(400, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end('Bad Request');
      return;
    }

    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

    let urlObj;
    let decodedRaw;
    let path;
    try {
      decodedRaw = decodeURIComponent(rawPath);
      urlObj = new URL(rawUrl, 'http://localhost');
      path = decodeURIComponent(urlObj.pathname);
    } catch {
      res.writeHead(400, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end('Bad Request');
      return;
    }

    if (
      decodedRaw.includes('\0')
      || path.includes('\0')
      || /(^|[\\/])\.\.([\\/]|$)/.test(decodedRaw)
    ) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end('Forbidden');
      return;
    }

    const cleanPath = path.replace(/\/+$/, '') || '/';
    if (cleanPath === '/api/health') {
      return sendJSON(res, 200, { ok: true, app: 'Reading Room', proxy: true });
    }
    if (path === '/api/config' && req.method === 'GET') {
      const serverProviders = [];
      if (process.env.DEEPSEEK_API_KEY) serverProviders.push('deepseek');
      if (process.env.GEMINI_API_KEY) serverProviders.push('gemini');
      if (process.env.OPENROUTER_API_KEY) serverProviders.push('openrouter');
      if (process.env.GROQ_API_KEY) serverProviders.push('groq');
      if (process.env.OPENAI_API_KEY) serverProviders.push('openai');
      return sendJSON(res, 200, {
        supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
        supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || '').trim(),
        serverProviders,
      });
    }
    if (path === '/api/ai') {
      if (req.method !== 'POST') {
        return sendJSON(res, 405, { error: 'Method not allowed' });
      }
      return await handleAI(req, res);
    }
    if (path === '/api/dict' && req.method === 'GET') {
      return await handleDict(req, res, urlObj);
    }
    if (path === '/api' || path.startsWith('/api/')) {
      return sendJSON(res, 404, { error: 'Not found' });
    }

    // Never serve non-public server/config/test/hidden files
    const lowered = cleanPath.toLowerCase();
    const blockedExact = new Set(['/package.json', '/package-lock.json', '/vercel.json', '/server.mjs', '/start.bat', '/deploy.md']);
    const blockedPrefix = ['/supabase/', '/tests/', '/node_modules/', '/api/'];
    if (
      blockedExact.has(lowered)
      || blockedPrefix.some((p) => lowered === p.slice(0, -1) || lowered.startsWith(p))
      || lowered.split('/').some((seg) => seg.startsWith('.'))
    ) {
      return await send404(res, req.method === 'HEAD');
    }

    const isHead = req.method === 'HEAD';
    let candidates;
    if (ROUTE_MAP[cleanPath]) {
      candidates = [ROUTE_MAP[cleanPath]];
    } else if (cleanPath.startsWith('/auth/') && !extname(cleanPath)) {
      candidates = ['/auth/index.html'];
    } else {
      candidates = [path, `${cleanPath === '/' ? '' : cleanPath}/index.html`];
      if (!extname(cleanPath) && cleanPath !== '/') {
        candidates.push(`${cleanPath}.html`);
      }
    }

    for (const candidate of candidates) {
      const target = safeResolve(candidate);
      if (target === null) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end('Forbidden');
        return;
      }
      const info = await stat(target).catch(() => null);
      if (info?.isFile()) {
        return await sendFile(res, target, 200, isHead);
      }
    }

    return await send404(res, isHead);
  } catch (e) {
    res.writeHead(500).end(String(e));
  }
});

// Automatically try next port if 5173 is busy
function listenOn(port) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && port < startPort + 10) {
      listenOn(port + 1);
    } else {
      console.error('Server failed to start:', err.message);
      process.exit(1);
    }
  });
  server.listen(port, () => {
    const url = `http://localhost:${port}`;
    console.log(`Reading Room is running at ${url}  (Ctrl+C to stop)`);
    if (!process.argv.includes('--no-open')) {
      const cmd = process.platform === 'win32'
        ? `start "" ${url}`
        : process.platform === 'darwin'
          ? `open ${url}`
          : `xdg-open ${url}`;
      exec(cmd);
    }
  });
}

listenOn(startPort);
