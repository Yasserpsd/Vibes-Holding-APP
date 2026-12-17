# Investors Club App — تطبيق نادي المستثمرين

Monorepo for the نادي المستثمرين mobile app (Vibes Ventures ecosystem — the brand is written in Latin «Vibes Ventures» even inside Arabic copy; never «فايبز القابضة», and not the Arabic transliteration «فيبس فينشرز»), published by شركة المجتمع الافتراضي للاستثمار (vcmem.com).
Full scope, business facts, integrations and milestones: `docs/PROJECT_BRIEF.md`. Read the relevant section before building any feature, and update the milestone status there when a milestone is done.

## Repo layout
- `app/` — Expo (React Native + TypeScript), iOS + Android
- `server/` — Node.js + TypeScript API with PostgreSQL, deployed on Railway
- `admin/` — web dashboard (later milestone)
- `docs/` — brief and decisions

## Working with the owner
- The owner works on Windows. Give PowerShell-compatible commands: short, one step at a time.
- The owner writes in Arabic (Egyptian dialect). Explain in simple Arabic. Code, comments and commit messages in English.
- Run commands yourself when possible. Ask before anything that costs money, publishes, or touches a live system.
- EAS builds count against a monthly quota. Do not trigger builds casually. UPDATED (owner, 2026-11-22: «عايز ديما نعتمد build الجديد… التحديث ده هنستخدمه فقط في اقل الظروف المستعجلة اوي»): changes ship in a NEW STORE BUILD by default — batch milestones into one build; an OTA update is only for a very urgent fix that cannot wait for a store review.
- Current environment: TEST. Never switch anything to production unless the owner says so explicitly.

## Hard rules
1. No secrets in code, git, logs or chat. Paymob secret key, API key and HMAC, the OpenAI key, the SMTP mailbox password, the RevenueCat webhook value, and the hub/Projects Bank bridge keys live only in environment variables (git-ignored `.env`, Railway variables, EAS environment variables). The app may contain only public values (API base URL, Paymob public key).
2. One identity source: accounts and memberships belong to the vcmem.com hub (Vibes AI Assistant plugin). The server never keeps its own separate member registry; it proxies and caches hub data.
3. The annual membership is purchased in-app only through Apple IAP / Google Play Billing (later milestone). Never show Paymob membership links, representative payment links, web prices, or any call to action to pay for membership outside the app. Paymob inside the app is for real-world services only.
4. Founder contact data (whatsapp, email, website) and pitch decks from the Projects Bank feed never reach the app unless that member unlocked that project. Enforce on the server and strip these fields from every other response.
5. Trust payment status only from server-side, HMAC-verified Paymob callbacks, never from the client SDK result.
6. Never change the existing Paymob integration callback URLs and never recreate Paymob keys: vcmem membership auto-activation depends on them. App payments use a per-payment notification URL that points to this server.
7. News items are never written by AI. Show only real items whose URL the server fetched successfully: original title, source name, time, the source's own snippet, and a «اقرأ من المصدر» button that opens the original page in-app. AI may only classify, deduplicate and rank.
8. User-specific API responses send `Cache-Control: no-store`. If Cloudflare or any CDN sits in front, bypass its cache for `/api/*`.
9. Preview builds use a separate app id (`.preview` suffix) and the name «Investors Club (تجريبي)». UPDATED (owner, 2026-10-21): the app's public name is Latin «Investors Club» in BOTH languages — launcher, store listings and the in-app club-name string; Arabic prose may still say «نادي المستثمرين». UPDATED (owner, 2026-10-17, launch phase): the preview is OPEN — anyone registers and signs in so the owner's circle tries the personas; `AUTH_ADMIN_ONLY=1` / `HUB_ALLOW_TEST_REGISTRATION=0` on Railway restore the old admins-only gate.

## UI and copy rules
- Arabic-first, forced RTL on both platforms. Font: IBM Plex Sans Arabic.
- Never use «مجاني / مجانًا / مجانية»; always «بدون رسوم».
- Use «رصيد» (not كريديت) and «الشراكات» (not الصفقات).
- English (owner, 2026-12-17): «مقر النادي» is «Venue» («Club Venue»), never «Headquarters», «Headquarter» or «HQ», in every English string a member or dashboard user can read.
- Numeric ranges in Arabic text must display the first value on the right: write en-dash ranges in logical order (`7%–8%`) or use words (من … إلى …). Never put a hyphen-minus between two numbers.
- Store and marketing wording: business club, partnership opportunities, services. No promised returns. Valuations always carry the disclaimer from the brief.
- Marketing content (benefits, prices, banners, golden companies, videos) is server-driven so the owner edits it from the dashboard. Do not hardcode it in the app.

## Stack
- App: Expo SDK (latest stable), TypeScript, expo-router, TanStack Query, expo-secure-store (tokens), expo-font, expo-updates. Later: expo-notifications, Paymob React Native SDK, RevenueCat.
- Server: Node.js LTS + TypeScript, Fastify, PostgreSQL, Zod validation, scheduled jobs.
- Delivery: EAS Build / Submit / Update. Source in a private GitHub repo.

## EAS profiles (`app/eas.json`)
- `development`: development client, internal distribution.
- `preview`: `distribution: internal`, Android `buildType: apk`, channel `preview`, `APP_ENV=test`, app id with `.preview` suffix.
- `production`: store distribution, channel `production`, `autoIncrement: true` with `cli.appVersionSource: remote`.

## Common commands (inside `app/`)
- Dev server: `npx expo start`
- Android test APK: `eas build --platform android --profile preview`
- OTA update — since 2026-11-22 only for an urgent fix (see «Working with the owner»); when one is needed it is done this way for EVERY runtime (owner rule, 2026-11-16: «كود واحد يعدل في كله… اي تعديل بعد كده يكون بنفس الطريقة»): commit first, then `npm run ota` — ONE command publishes the committed tree to every production runtime (the list is `app/ota-runtimes.json`; a version bump adds itself) and to preview, then reads each one back from u.expo.dev and prints «ALL GOOD» or the problems. The owner runs it (production publishing is his); never hand him separate `eas update` commands or `$env:` lines. It refuses uncommitted work in `app/`. The update message is the last commit's subject, or `npm run ota "short english message"`.
- What every runtime serves right now, publishing nothing: `npm run ota:check` (Claude may run it). The commands it would run: `npm run ota -- --dry-run`.
- Production release (later): `eas build --platform all --profile production --auto-submit`

## Budget discipline (the owner pays for every token and every build)
- Before any task, give a short plan (max 5 bullets) and wait for the owner's OK before executing.
- Read only the files the task needs. Never scan the whole repo, node_modules, lock files, .expo or build output. Prefer targeted search over reading whole files, and do not re-read unchanged files.
- Keep replies short: no long explanations, no pasting code back, no recaps.
- If the same error survives 2 fix attempts, stop, explain in simple Arabic, and ask. Never loop.
- No subagents, parallel agents, web browsing or MCP tools without the owner's OK.
- Never run eas build or any paid or quota-limited action without the owner's explicit OK in the current message. Typecheck and lint must pass locally first. A store build is the default way to ship (owner, 2026-11-22); OTA only when urgent.
- Add only the packages the task needs. Ask before adding any paid service.
- One milestone per session. At the end, update the milestone checklist in docs/PROJECT_BRIEF.md with a short status so a new session can continue without re-exploring, then tell the owner to start a new session.
