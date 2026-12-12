// Vercel Serverless Function: GET /api/dict?word=...
export default async function handler(req, res) {
  const word = String(req.query?.word || '').trim().toLowerCase();
  if (!word) return res.status(200).json({ found: false, entries: [] });

  try {
    const upstream = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
    if (upstream.ok) {
      const data = await upstream.json();
      if (Array.isArray(data) && data[0]?.meanings?.length) {
        return res.status(200).json({ found: true, source: 'dictionaryapi', entries: data });
      }
    }
  } catch { /* fall through */ }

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
          return res.status(200).json({
            found: true,
            source: 'datamuse',
            entries: [{ word: match.word, phonetic: '', phonetics: [], meanings }],
          });
        }
      }
    }
  } catch { /* offline */ }

  return res.status(200).json({ found: false, entries: [] });
}
