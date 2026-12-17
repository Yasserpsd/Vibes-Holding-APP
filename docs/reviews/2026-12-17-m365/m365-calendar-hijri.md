# M365 — m365-calendar-hijri (items 12 and 13)

App only. No server change (no date field was missing), no commit, no deploy.

## Built

### M365-13 Hijri date beside the Gregorian one
- **Hermes check:** Hermes hands `Intl` to each phone's own libraries; its Intl notes warn of differences between platforms and OS versions (calendar configuration problems on old Android) and do not promise `islamic-umalqura`. So it is not used.
- `app/src/lib/hijri.ts`: pure table of Umm al-Qura month lengths, 1440–1500 AH (2018-09-11 to 2077), taken from ICU; no package.
- One formatter for every screen: `formatHijriDate(date, dates?)` in `app/src/lib/format.ts` («8 رجب 1448 هـ» / "8 Rajab 1448 AH"; several days in words). Western digits, Gregorian stays the main line, Hijri is the quieter line under it.

Screens that now show it:
1. Agenda list (event cards)
2. Event page
3. Event ticket (the confirmation)
4. Workshop ad popup
5. Post page that carries an event date
6. HQ page: my visits and waiting-list rows
7. Home «موعدك القادم» card
8. HQ booking: under the day chips, for the chosen day
9. HQ entry pass
10. HQ admin requests list
11. Advisor booking card (chosen day, before confirming)

### M365-12 «أضف إلى التقويم» on agenda events
- New button (`app/src/components/AgendaCalendarButton.tsx`): same label, style, icon and `addToCalendar` hand-off as HQ (no permission; hidden on a binary without the calendar module).
- Places: event page (under «تذكرتي» for a confirmed seat; otherwise at the bottom, for any event not yet over) and the event ticket (unless expired).
- Entry: title, Riyadh start and end (2 hours when no end), venue or «أونلاين», notes with the event link `…/go/agenda/<id>` (all days listed when several). The private online link is never put in.
- HQ buttons (HQ page, home next-visit card) are unchanged.

## Files
- New: `app/src/lib/hijri.ts`, `app/src/lib/agendaCalendar.ts`, `app/src/components/AgendaCalendarButton.tsx`, `app/scripts/m365-calendar-hijri.test.mjs`
- Edited: `lib/format.ts`, `lib/calendar.ts` (optional `allDay` only; backwards compatible), `app/agenda/{index,[id]}.tsx`, `app/agenda/ticket/[id].tsx`, `app/hq/{index,book,admin}.tsx`, `app/hq/pass/[id].tsx`, `app/posts/[id].tsx`, `components/{NextVisitCard,WorkshopAd}.tsx`, `components/advisor/HqProposalCard.tsx`
- **Shared files:** `i18n/strings/ar.json` and `en.json`, one line each: `agenda.calendarNotes`

No new packages, native or config changes, env vars or migrations. No owner step on a live system.

## Checks
- `node --test scripts/m365-calendar-hijri.test.mjs` (inside `app/`): 8/8, including every day of 1440–1500 against ICU and known month starts.
- `tsc --noEmit` (whole app) clean; `eslint` on the touched files clean.

## Decisions awaiting a yes (current behaviour first)
1. The calendar button shows before booking too. Alternative: confirmed seats only, as HQ does.
2. Hand-picked (non-consecutive) days: the entry is the next day ahead, the notes list all. Alternative: one button per day.
3. No Hijri on the home «أحدث الفعاليات» strip (its small date badge has no room), the inbox or search. Add if wanted.
4. No Hijri in server messages (reminders, WhatsApp, e-mail). Would be a server item.

## Not verified
- Nothing was seen on a device or emulator: layout, RTL, light mode.
- The calendar hand-off for agenda events on Android and iOS, above all an event with no time (all-day).
- Ramadan and Eid announced by moon sighting can differ by a day from Umm al-Qura.
