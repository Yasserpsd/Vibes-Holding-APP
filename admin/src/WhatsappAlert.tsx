import { useEffect, useState } from 'react';

import { api, type WhatsappBalance } from './api';
import { formatDateTime, formatNumber } from './format';
import './whatsappAlert.css';

/**
 * M347 (owner, 2026-12-10): when Meta refuses the club's WhatsApp messages because the account balance is unpaid, no
 * sign-in code reaches a member, and the management must learn it without looking for it. The server remembers the
 * refusals (whatsapp/service.ts `balanceState`); this notice sits above every section while the last one is recent,
 * and turns to «عاد الإرسال» for a day once a later message is delivered. Asked once a minute, admins only.
 */
export function WhatsappAlert() {
  const [balance, setBalance] = useState<WhatsappBalance | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void api.whatsappBalance().then((answer) => alive && setBalance(answer)).catch(() => undefined);
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  if (!balance || balance.state === 'ok') return null;
  if (balance.state === 'recovered') {
    return (
      <section className="wa-alert ok" role="status">
        <strong>عاد الإرسال على واتساب</strong>
        <p>وصلت رسالة أُرسلت بعد آخر رفض، ورسائل النادي ورموز الدخول تُسلَّم إلى الأعضاء من جديد.</p>
      </section>
    );
  }
  return (
    <section className="wa-alert" role="alert">
      <strong>ترفض Meta رسائل واتساب النادي لأن رصيد الحساب لديها غير مسدَّد</strong>
      <p>لا تصل رموز الدخول ولا رسائل النادي إلى الأعضاء على واتساب حتى يُسدَّد الرصيد. يُرجى سداده من صفحة الفوترة في حساب واتساب للأعمال لدى Meta.</p>
      <p className="muted">
        <span>آخر رسالة مرفوضة: {formatDateTime(balance.lastRefusedAt)}</span>
        <span> · </span>
        <span>الرسائل المرفوضة حتى الآن: <b className="num">{formatNumber(balance.refused)}</b></span>
      </p>
    </section>
  );
}
