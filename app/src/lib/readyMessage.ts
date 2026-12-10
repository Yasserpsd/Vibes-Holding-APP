import { useEffect, useEffectEvent, useState } from 'react';
import { AppState, Linking } from 'react-native';

import { authApi, type PhoneStepResult } from '@/api/auth';

/** How long the code may take before the screen offers the other road. Most codes are typed well inside it. */
const OFFER_AFTER_MS = 20_000;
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
  const reply = step?.reply ?? null;
  const token = step?.stepToken ?? null;
  // Each fact is kept with the step it belongs to, so a new step (a resend, another number) starts clean.
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [lateFor, setLateFor] = useState<string | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [cannotOpen, setCannotOpen] = useState(false);

  useEffect(() => {
    if (!reply || !token) return;
    const id = setTimeout(() => setLateFor(token), OFFER_AFTER_MS);
    return () => clearTimeout(id);
  }, [reply, token]);

  const onProven = useEffectEvent((word: string) => finish(word));

  useEffect(() => {
    if (!reply || !token) return;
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
          await onProven(reply.code);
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
  }, [reply, token]);

  const open = async () => {
    if (!reply || !token) return;
    setCannotOpen(false);
    try {
      await Linking.openURL(`https://wa.me/${reply.to}?text=${encodeURIComponent(reply.text)}`);
      setOpenedFor(token);
    } catch {
      setCannotOpen(true);
    }
  };

  const failed = token !== null && failedFor === token;
  return {
    /** The server offers this road for the step. */
    available: reply !== null,
    /** Meta reported the code undelivered (or refused the send: `step.sent === false`). */
    failed,
    /** Time to draw the button: the code is late or did not arrive. */
    offered: reply !== null && (failed || step?.sent === false || lateFor === token),
    /** The member went to WhatsApp for this step; the screen waits for his message. */
    opened: token !== null && openedFor === token,
    cannotOpen,
    open,
  };
}
