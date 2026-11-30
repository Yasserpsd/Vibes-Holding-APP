import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * Owner, 2026-11-30: members open a notification right after a management message is published and read «تعذّر
 * الاتصال بالخادم» — on screens that ask the server for nothing slow. Two things can make the WHOLE server go
 * quiet like that, and until now neither left a trace:
 *  - a background task that fails with nobody listening ends the Node process (the platform restarts it, and for
 *    that minute every request of every member fails). From now on such a failure is logged and counted, and the
 *    server keeps answering;
 *  - one long piece of work holding the event loop, so no request is even read.
 * The dashboard's health answer shows since when this process runs, the failures it survived and the longest
 * stalls, so the next time it is reported the cause can be read instead of guessed.
 */
const startedAt = new Date();
let rejections = 0;
let lastRejection: { at: string; message: string } | null = null;
const stalls: { at: string; ms: number }[] = [];
const STALL_MS = 1000;
const WINDOW_MS = 60_000;
const lag = monitorEventLoopDelay({ resolution: 50 });
let installed = false;

type Log = { error: (data: object, text: string) => void; warn: (data: object, text: string) => void };

export function guardProcess(log: Log): void {
  if (installed) return;
  installed = true;
  process.on('unhandledRejection', (reason) => {
    rejections += 1;
    lastRejection = { at: new Date().toISOString(), message: (reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)).slice(0, 300) };
    log.error({ err: reason }, 'unhandled rejection: logged, the server keeps serving');
  });
  lag.enable();
  // One reading a minute: a minute whose longest stall passed a second is kept (the last 30), then the meter starts again.
  const timer = setInterval(() => {
    const ms = Math.round(lag.max / 1e6);
    if (ms >= STALL_MS) {
      stalls.push({ at: new Date().toISOString(), ms });
      if (stalls.length > 30) stalls.shift();
      log.warn({ ms }, 'the event loop stalled');
    }
    lag.reset();
  }, WINDOW_MS);
  timer.unref();
}

export function runtimeStatus(now = Date.now()) {
  return {
    startedAt: startedAt.toISOString(),
    uptimeMinutes: Math.floor((now - startedAt.getTime()) / 60_000),
    unhandledRejections: rejections,
    lastRejection,
    stalls: [...stalls],
  };
}
