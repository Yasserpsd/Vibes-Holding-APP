// Vibes Web Agent — Pick Model v2 (M339, 2026-12-08). Saved in n8n as draft 6ca92622 on 2026-12-09 (tested); live once the owner publishes it.
// What changed from v1 (2026-10-29), read off the production run of 2026-12-08:
//  - the slow model was chosen by TOPIC words («مبيعات», «نسبة», «عقد», «خطة», «تقييم»…) that members use in plain questions:
//    #5 and #6 took 40–47 s for the word «مبيعات» alone. Now it is chosen only when the member ASKS for an analysis,
//    a comparison, a diagnosis or a study, attaches a file, or writes a long multi-question message;
//  - the length of the context no longer decides: since M183 the server appends the member's activity block (and since
//    M339 the app guide) to it, so «more than 1500 characters» was true for most messages sent from a project screen;
//  - the model ids come from Config only (gpt-5 / gpt-5-mini shut down on 2026-12-11; the fall-backs name their replacements).
const cfg = $('Config').first().json;
const b = $json.body || {};
const event = String(b.event || 'message');
const text = String((b.message && b.message.text) || '');
const t = text.trim();
const GREET = /^(?:و?عليكم\s*السلام(?:\s*و\s*رحمة\s*الله(?:\s*و\s*بركاته)?)?|السلام\s*عليكم(?:\s*و\s*رحمة\s*الله(?:\s*و\s*بركاته)?)?|سلام|هلا|هلا\s*والله|يا\s*هلا|اهلا|أهلا|أهلًا|اهلين|أهلين|مرحبا|مرحبًا|مرحبتين|صباح\s*الخير|صباح\s*النور|مساء\s*الخير|مساء\s*النور|كيف\s*حالك|كيفك|شلونك|hi|hello|hey|good\s*(?:morning|evening)|شكرا|شكرًا|تسلم|يعطيك\s*العافية|مشكور)\W*$/i;
// A request to analyse, never a topic: the verb (or its noun) of comparing, analysing, diagnosing, studying, evaluating a named thing.
const ANALYZE = /(قارن|مقارن[ةه]|فرق بين|[أا]يهما|[أا]يهم [أا]فضل|حل[ّ]?ل |حل[ّ]?لي|تحليل|شخ[ّ]?ص|تشخيص|دراس[ةه] جدوى|جدوى|قي[ّ]?م (لي|مشروع|شرك|الفرص|هذا|هذي)|تقييم (مشروع|شرك|منش[أا]|الفرص|هذا)|خط[ةه] (عمل|تسويق|توسع|مفصل)|نموذج العمل|راجع (لي )?(ال)?عقد|compare|analy[sz]e|evaluate|feasibility|business plan)/i;
const questions = (t.match(/[?؟]/g) || []).length;
// M151: a PDF attached from the app is always an analysis.
const hasFile = !!(b.message && b.message.file && typeof b.message.file === 'object' && b.message.file.url);
let model = String(cfg.model_light || 'gpt-6.1-terra'), effort = String(cfg.effort_light || 'low'), why = 'light';
if (event === 'identified') { why = 'identified'; }
else if (GREET.test(t) && t.length <= 40) { why = 'greeting'; }
else if (hasFile || ANALYZE.test(t) || t.length > 700 || questions >= 4) { model = String(cfg.model_deep || 'gpt-6.2-sol'); effort = String(cfg.effort_deep || 'low'); why = hasFile ? 'file' : 'deep'; }
return [{ json: { body: b, chatInput: text, model, effort, routeReason: why, event } }];
