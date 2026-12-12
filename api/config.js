// Vercel Serverless Function: GET /api/config
// Exposes ONLY public client config (Supabase URL + public anon key) and which server-side AI providers are enabled.
export default function handler(req, res) {
  const serverProviders = [];
  if (process.env.DEEPSEEK_API_KEY) serverProviders.push('deepseek');
  if (process.env.GEMINI_API_KEY) serverProviders.push('gemini');
  if (process.env.OPENROUTER_API_KEY) serverProviders.push('openrouter');
  if (process.env.GROQ_API_KEY) serverProviders.push('groq');
  if (process.env.OPENAI_API_KEY) serverProviders.push('openai');

  return res.status(200).json({
    supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
    supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || '').trim(),
    serverProviders,
  });
}
