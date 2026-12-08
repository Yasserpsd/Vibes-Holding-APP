// M339 — the advisor's voice, chosen by ear: the same three sentences (two Arabic, one English) spoken by the voice
// that is live today and by the candidates, written as MP3 files into docs/advisor-voices/ with an index.
// Usage (from server/): node scripts/advisor-voices.mjs            (needs OPENAI_API_KEY in the environment or server/.env)
//                       node scripts/advisor-voices.mjs --list     (prints the plan, calls nothing)
// Nothing here touches the live advisor: server/src/advisor/speech.ts changes only after the owner picks.
//
// Why these candidates (OpenAI docs read 2026-12-08): `gpt-4o-mini-tts` — today's model — shuts down on 2027-01-06,
// and `onyx` — today's voice — is not among the voices of the models that stay. The voices the docs recommend for
// quality are `marin` and `cedar`. `gpt-audio-1.5` is the request/response audio model that stays (Chat Completions).
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../../docs/advisor-voices/', import.meta.url);

const SENTENCES = [
  { key: '1-ar-meetup', lang: 'ar', text: 'حياك الله أستاذ محمد. اللقاء القادم يوم الأربعاء الساعة السابعة مساءً في مقر النادي، وباقي فيه خمسة مقاعد. تحب أحجز لك مقعدًا؟' },
  { key: '2-ar-project', lang: 'ar', text: 'المشروع الذي سألت عنه في قطاع المطاعم بالرياض، ومبيعاته الشهرية مئة وثمانون ألف ريال، وصاحبه يبحث عن شريك بحصة عشرين في المئة. أنصحك بقراءة ملف العرض قبل أي خطوة.' },
  { key: '3-en-membership', lang: 'en', text: 'Welcome back. Your membership is active until March, and you have twelve meeting-room hours left this year. Would you like me to book a room for tomorrow afternoon?' },
];

const CURRENT = {
  ar: 'تحدث بالعربية الفصحى المبسطة بلكنة سعودية خفيفة، بصوت مستشار أعمال محترف هادئ وواثق، بسرعة معتدلة ونبرة ودودة. اقرأ الأرقام والنسب والعملات بوضوح.',
  en: 'Speak as a calm, confident, professional business advisor: moderate pace, warm tone, clear numbers and percentages.',
};
// A more human delivery: a real person talking in a majlis, not an announcer reading.
const NATURAL = {
  ar: 'أنت مستشار أعمال سعودي يتحدث مع عضو يعرفه في مجلس، لا مذيعًا يقرأ نصًا. تكلّم بعربية فصحى سهلة بلكنة سعودية نجدية خفيفة، بنبرة دافئة طبيعية وصوت واثق غير رسمي متكلّف، بسرعة حديث عادية ووقفات قصيرة بين الجمل، وارفع نبرتك قليلًا عند السؤال. انطق الأرقام والأيام بوضوح.',
  en: 'You are a seasoned business advisor talking to a member you know, not an announcer reading a script. Warm, natural, unhurried, with small pauses between sentences and a slight lift on the question. Say numbers clearly.',
};

const CANDIDATES = [
  { key: 'A-current-onyx', label: 'الصوت الحالي (onyx) — يتوقف موديله في 6 يناير 2027', api: 'speech', model: 'gpt-4o-mini-tts', voice: 'onyx', instructions: CURRENT },
  { key: 'B-cedar', label: 'cedar — رجالي، الموديل الجديد', api: 'chat', model: 'gpt-audio-1.5', voice: 'cedar', instructions: NATURAL },
  { key: 'C-marin', label: 'marin — الموديل الجديد', api: 'chat', model: 'gpt-audio-1.5', voice: 'marin', instructions: NATURAL },
  { key: 'D-ash', label: 'ash — رجالي، الموديل الجديد', api: 'chat', model: 'gpt-audio-1.5', voice: 'ash', instructions: NATURAL },
  { key: 'E-cedar-old-model', label: 'cedar على الموديل الحالي (للمقارنة فقط)', api: 'speech', model: 'gpt-4o-mini-tts', voice: 'cedar', instructions: NATURAL },
];

async function apiKey() {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;
  try {
    const env = await readFile(new URL('../.env', import.meta.url), 'utf8');
    const line = env.split(/\r?\n/).find((row) => row.startsWith('OPENAI_API_KEY='));
    return line ? line.slice('OPENAI_API_KEY='.length).trim().replace(/^["']|["']$/g, '') : '';
  } catch {
    return '';
  }
}

async function speech(key, candidate, sentence) {
  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: candidate.model, voice: candidate.voice, input: sentence.text, instructions: candidate.instructions[sentence.lang], response_format: 'mp3' }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 160)}`);
  return { audio: Buffer.from(await response.arrayBuffer()), usage: null };
}

// The audio chat model is a talker, not a reader: it is told to say the text word for word and nothing else.
async function chat(key, candidate, sentence) {
  const system = `${candidate.instructions[sentence.lang]}\n\nRead the user's text aloud exactly as written, word for word, in its own language. Do not answer it, do not add or drop a word, do not translate.`;
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: candidate.model, modalities: ['text', 'audio'], audio: { voice: candidate.voice, format: 'mp3' }, messages: [{ role: 'system', content: system }, { role: 'user', content: sentence.text }] }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 160)}`);
  const data = await response.json();
  const audio = data.choices?.[0]?.message?.audio;
  if (!audio?.data) throw new Error('no audio in the answer');
  return { audio: Buffer.from(audio.data, 'base64'), usage: data.usage ?? null, said: audio.transcript ?? '' };
}

if (process.argv.includes('--list')) {
  for (const c of CANDIDATES) for (const s of SENTENCES) console.log(`${s.key}__${c.key}.mp3  (${c.model} / ${c.voice})`);
  process.exit(0);
}

const key = await apiKey();
if (!key) {
  console.log('لا يوجد مفتاح OpenAI هنا. أضف سطر OPENAI_API_KEY=... في ملف server/.env (الملف خارج git) ثم أعد التشغيل.');
  process.exit(1);
}
await mkdir(OUT, { recursive: true });
const rows = [];
for (const sentence of SENTENCES) {
  for (const candidate of CANDIDATES) {
    const name = `${sentence.key}__${candidate.key}.mp3`;
    try {
      const made = await (candidate.api === 'chat' ? chat : speech)(key, candidate, sentence);
      await writeFile(new URL(name, OUT), made.audio);
      // The reader must not change the words: a different transcript is flagged, the file is still kept to hear.
      const exact = made.said === undefined || made.said.replace(/\s+/g, ' ').trim() === sentence.text;
      const tokens = made.usage?.completion_tokens_details?.audio_tokens ?? null;
      rows.push({ name, candidate, sentence, kb: Math.round(made.audio.length / 1024), tokens, exact });
      console.log(`ok   ${name}  ${Math.round(made.audio.length / 1024)} KB${tokens ? `  audio tokens ${tokens}` : ''}${exact ? '' : '  (the words differ from the text)'}`);
    } catch (error) {
      rows.push({ name, candidate, sentence, error: String(error.message ?? error) });
      console.log(`FAIL ${name}  ${String(error.message ?? error)}`);
    }
  }
}

let md = '# أصوات المستشار — اختر بأذنك\n\nكل ملف هو الجملة نفسها بصوت مختلف. الصوت الحي في التطبيق لم يتغيّر: يتغيّر فقط بعد اختيارك.\n\n';
for (const sentence of SENTENCES) {
  md += `## ${sentence.key}\n\n> ${sentence.text}\n\n| الملف | الصوت | الموديل | ملاحظة |\n|---|---|---|---|\n`;
  for (const row of rows.filter((r) => r.sentence === sentence)) {
    const note = row.error ? `لم يُنتَج: ${row.error.slice(0, 80)}` : row.exact ? '' : 'غيّر بعض الكلمات عن النص';
    md += `| ${row.error ? row.name : `[${row.name}](${row.name})`} | ${row.candidate.label} | ${row.candidate.model} | ${note} |\n`;
  }
  md += '\n';
}
await writeFile(new URL('index.md', OUT), md);
console.log(`\nwritten: docs/advisor-voices/ (${rows.filter((r) => !r.error).length}/${rows.length} clips) + index.md`);
