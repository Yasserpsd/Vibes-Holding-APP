import { APP_STORE_URL, PLAY_STORE_URL } from '../legal/applink.js';
import { APP_STORE_BADGE, PLAY_STORE_BADGE } from '../legal/badges.js';

/**
 * M295: the page behind a member's QR (`/c/<token>`). A phone's own camera opens it; the app has no scanner and
 * needs none. The page names nobody and looks nothing up — it only hands the opaque token to the app
 * (`<scheme>://directory/card/<token>`), where a signed-in member with an active membership sees the card. A phone
 * without the app gets the two store badges. Same look as the `/app` page (white, bilingual, official badges).
 */
export function cardPage(token: string | null, appScheme: string, userAgent: string): string {
  const link = token ? `${appScheme}://directory/card/${token}` : '';
  // Android follows the app address by itself; an iPhone without the app would show an error for it, so there the tap decides.
  const auto = token && /Android/i.test(userAgent) ? `<script>setTimeout(function(){location.href=${JSON.stringify(link)}},350)</script>` : '';
  const body = token
    ? `<h1>بطاقة تعارف من Investors Club</h1>
<h2>An Investors Club introduction card</h2>
<p>افتح البطاقة في التطبيق للاطلاع عليها وإرسال طلب تعارف.</p>
<p class="en">Open the card in the app to view it and send an introduction request.</p>
<a class="open" href="${link}">افتح البطاقة في التطبيق · Open in the app</a>
<div class="hint">ليس لديك التطبيق؟ حمّله ثم امسح الرمز مرة أخرى · No app yet? Install it, then scan the code again</div>`
    : `<h1>هذا الرمز غير صالح</h1>
<h2>This code is not valid</h2>
<p>اطلب من صاحب البطاقة عرض رمزه من التطبيق مرة أخرى.</p>
<p class="en">Ask the card holder to show the code from the app again.</p>`;
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Investors Club — بطاقة تعارف</title>
<style>
body{margin:0;background:#fff;color:#0d274a;font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.card{max-width:440px;width:100%;text-align:center;border:1px solid #e7ad3f;border-radius:24px;padding:36px 28px;box-shadow:0 24px 60px rgba(13,39,74,.12)}
h1{font-size:22px;margin:0 0 4px;line-height:1.4}
h2{font-size:17px;font-weight:600;margin:0 0 14px;direction:ltr}
p{font-size:14.5px;line-height:1.8;color:#4A5568;margin:0 0 4px}
p.en{direction:ltr;font-size:13px;margin-bottom:18px}
.open{display:block;margin:6px 0 16px;padding:14px 16px;border-radius:14px;background:#0d274a;color:#f3c969;font-weight:700;font-size:15px;text-decoration:none}
.badges{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin:8px 0 10px}
.badges a{line-height:0}.badges img{height:48px;width:auto;border-radius:8px}
.hint{font-size:12px;color:#718096;margin:0 0 12px}
</style></head><body>
<div class="card">
${body}
<div class="badges">
<a href="${APP_STORE_URL}" aria-label="App Store"><img alt="Download on the App Store" src="${APP_STORE_BADGE}"></a>
<a href="${PLAY_STORE_URL}" aria-label="Google Play"><img alt="Get it on Google Play" src="${PLAY_STORE_BADGE}"></a>
</div>
</div>${auto}</body></html>`;
}
