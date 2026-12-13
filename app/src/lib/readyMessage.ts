import { useEffect, useEffectEvent, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { authApi, type PhoneStepResult } from '@/api/auth';

/** How long the code may take before the screen offers the other road. Most codes are typed well inside it. */
// Owner, 2026-12-10: «خلي زرار واتس اب يظهر بعد 15 ثانية لو ما دخلت الكود»; 2026-12-14: «خليه يوصل بعد 5 ثواني بس لما العميل ميوصلوش».
const OFFER_AFTER_MS = 5_000;
const ASK_EVERY_MS = 4_000;

/**
 * M343 (owner, 2026-12-10: «واتس اب فقط… شوف طريقة بديلة تبقي برده واتس اب بحيث يوصله الكود»): the other road of every
 * WhatsApp code step. When the code does not arrive, the member sends the club ONE ready message from his own
 * WhatsApp; the server sees it come from the step's number and the step finishes by itself, with no code typed.
 *
 * The hook asks the server where the step stands every few seconds (and the moment the app comes back from
 * WhatsApp), so the screen also learns at once that Meta could not deliver the code. A server that sends no `reply`
 * (an older one, or one that does not know the club's number) leaves the screen exactly as it was.
 *
 * `finish` gets the word that now stands for the code; it runs once per proven step, and again only if it threw.
 */
export function useReadyMessage(step: PhoneStepResult | null, finish: (word: string) => Promise<void>) {
  // Plain values, not the `reply` object: a screen that rebuilds its step on every render must not restart the clocks.
  const to = step?.reply?.to ?? null;
  const text = step?.reply?.text ?? '';
  const word = step?.reply?.code ?? '';
  const token = step?.stepToken ?? null;
  // Each fact is kept with the step it belongs to, so a new step (a resend, another number) starts clean.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [lateFor, setLateFor] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [cannotOpen, setCannotOpen] = useState(false);

  useEffect(() => {
    if (!to || !token) return;
    const id = setTimeout(() => setLateFor(token), OFFER_AFTER_MS);
    return () => clearTimeout(id);
  }, [to, token]);

  const onProven = useEffectEvent((proven: string) => finish(proven));

  useEffect(() => {
    if (!to || !word || !token) return;
    let alive = true;
    let working = false;
    let over = false;
    const ask = async () => {
      if (working || over) return;
      working = true;
      try {
        const { state } = await authApi.phoneState(token);
        if (!alive) return;
        if (state === 'failed') setFailedFor(token);
        if (state === 'gone') over = true;
        if (state === 'proven') {
          // A throw (the network, mostly) leaves the step proven on the server: the next round finishes it.
          await onProven(word);
          over = true;
        }
      } catch {
        // The next round asks again.
      } finally {
        working = false;
      }
    };
    const id = setInterval(() => void ask(), ASK_EVERY_MS);
    const back = AppState.addEventListener('change', (next) => {
      if (next === 'active') void ask();
    });
    return () => {
      alive = false;
      clearInterval(id);
      back.remove();
    };
  }, [to, word, token]);

  const open = async () => {
    if (!to || !token) return;
    setCannotOpen(false);
    try {
      await Linking.openURL(`https://wa.me/${to}?text=${encodeURIComponent(text)}`);
      setOpenedFor(token);
    } catch {
      setCannotOpen(true);
    }
  };

  const failed = token !== null && failedFor === token;
  return {
    /** The server offers this road for the step. */
    available: to !== null,
    /** Meta reported the code undelivered (or refused the send: `step.sent === false`). */
    failed,
    /** Time to draw the button: the code is late or did not arrive. */
    offered: to !== null && (failed || step?.sent === false || lateFor === token),
    /** The member went to WhatsApp for this step; the screen waits for his message. */
    opened: token !== null && openedFor === token,
    cannotOpen,
    open,
  };
}
