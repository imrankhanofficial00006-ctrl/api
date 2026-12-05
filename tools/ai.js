const { axios, need, fail, T } = require('../lib/h');

async function groq(prompt, model, system) {
  const key = process.env.GROQ_API_KEY;
  if (!key) fail('Set GROQ_API_KEY in Railway Variables (free at console.groq.com).', 501);
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
  const r = await axios.post('https://api.groq.com/openai/v1/chat/completions', { model, messages }, { headers: { Authorization: 'Bearer ' + key }, timeout: 60000 });
  return { model, answer: r.data.choices[0].message.content };
}
const chat = (name, title, desc, fn) => T(name, title, 'ai', desc, ['text'], async q => { need(q, 'text'); return fn(q.text); });

module.exports = [
  chat('gpt', 'Chat GPT', 'GPT-style chat (Groq hosted).', t => groq(t, process.env.GPT_MODEL || 'openai/gpt-oss-120b')),
  chat('llama-3.3-70b-versatile', 'Llama 3.3 70B Chat', 'Llama 3.3 70B chat.', t => groq(t, 'llama-3.3-70b-versatile')),
  chat('blackboxai', 'BlackboxAI Chat', 'Coding assistant chat.', t => groq(t, 'llama-3.3-70b-versatile', 'You are a helpful expert coding assistant.')),
  chat('gemini', 'Gemini Chat', 'Google Gemini chat.', async t => {
    const key = process.env.GEMINI_API_KEY;
    if (!key) fail('Set GEMINI_API_KEY in Railway Variables (free at aistudio.google.com).', 501);
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const r = await axios.post(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, { contents: [{ parts: [{ text: t }] }] }, { timeout: 60000 });
    return { model, answer: r.data.candidates[0].content.parts.map(p => p.text).join('') };
  }),
  T('translate', 'Translate Text', 'ai', 'Translate text. to = language code (en, ur, hi...).', ['text', 'to'], async q => {
    need(q, 'text');
    const to = q.to || 'en';
    const d = (await axios.get('https://translate.googleapis.com/translate_a/single', { params: { client: 'gtx', sl: 'auto', tl: to, dt: 't', q: q.text } })).data;
    return { from: d[2], to, text: d[0].map(x => x[0]).join('') };
  }),
  chat('summarize', 'AI Summarizer', 'Summarize long text.', t => groq(t, 'llama-3.3-70b-versatile', 'Summarize the text in a few clear sentences. Reply in the same language as the text.')),
  chat('grammar', 'AI Grammar Fix', 'Fix spelling and grammar.', t => groq(t, 'llama-3.3-70b-versatile', 'Fix spelling and grammar. Return only the corrected text.'))
];
