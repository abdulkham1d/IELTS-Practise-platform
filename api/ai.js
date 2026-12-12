// Vercel Serverless Function: POST /api/ai
// Uses the user's API key if provided, OR falls back to optional server-side Vercel env vars
// (DEEPSEEK_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, OPENAI_API_KEY).
const PROVIDER_URLS = {
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};

const ENV_KEYS = {
  deepseek: 'DEEPSEEK_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  openai: 'OPENAI_API_KEY',
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { provider, apiKey, model, baseUrl, prompt, json = true, temperature = 0.2 } = req.body || {};
  if (!provider || !prompt) return res.status(400).json({ error: 'Missing provider or prompt' });

  const resolvedKey = (apiKey || '').trim() || process.env[ENV_KEYS[provider]] || '';

  try {
    if (provider === 'gemini') {
      if (!resolvedKey) return res.status(400).json({ error: 'Missing Gemini API key' });
      const mdl = (model || 'gemini-2.5-flash').trim();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent`;
      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': resolvedKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) },
        }),
      });
      const raw = await upstream.text();
      if (!upstream.ok) return res.status(upstream.status).json({ error: `Gemini (${upstream.status}): ${raw.slice(0, 300)}` });
      const data = JSON.parse(raw);
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      return res.status(200).json({ text, provider: 'gemini', model: mdl });
    }

    if (provider === 'ollama') {
      return res.status(400).json({ error: 'Local Ollama is only available when running Reading Room locally on your computer.' });
    }

    const endpoint = provider === 'custom' ? (baseUrl || '').trim() : (baseUrl?.trim() || PROVIDER_URLS[provider]);
    if (!endpoint) return res.status(400).json({ error: `Unknown provider or missing base URL: ${provider}` });
    if (!resolvedKey && provider !== 'custom') return res.status(400).json({ error: `Missing ${provider} API key` });

    const headers = { 'Content-Type': 'application/json' };
    if (resolvedKey) headers.Authorization = `Bearer ${resolvedKey}`;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = req.headers.origin || 'https://reading-room.vercel.app';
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

    if (json && ['deepseek', 'openai', 'groq'].includes(provider) && !String(model).includes('reasoner')) {
      payload.response_format = { type: 'json_object' };
    }

    const upstream = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload) });
    const raw = await upstream.text();
    if (!upstream.ok) return res.status(upstream.status).json({ error: `${provider} (${upstream.status}): ${raw.slice(0, 300)}` });
    const data = JSON.parse(raw);
    const text = data?.choices?.[0]?.message?.content || '';
    return res.status(200).json({ text, provider, model: payload.model });
  } catch (err) {
    return res.status(502).json({ error: `${provider} network error: ${err.message}` });
  }
}
