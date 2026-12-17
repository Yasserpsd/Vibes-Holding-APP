import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import { ACTION_ACCEPT, ACTION_DECLINE, cleanQueue, CONTACT_CATEGORY, failureOutcome, queueWith, readPress, type Pending } from './contactActionRules';

/**
 * M365-3 «قبول / اعتذار من الإشعار»: the notification of a contact request (server category `contact_request`) carries
 * two buttons, and the answer leaves WITHOUT opening the app — with the session kept on the device, through the same
 * accept / decline routes the requests screen uses (the server answers a repeated press with the same 200).
 *
 * How a press reaches this file:
 *  - Android, app closed or in the background: expo-notifications runs the background task below through
 *    expo-task-manager, in a JS context that draws nothing. That is why the task is defined from the app's ENTRY
 *    file (`app/index.ts`): the router's screens — `_layout.tsx` included — are never evaluated there.
 *  - iOS, and Android while the app's JS is alive: the response listener below (registered at the same moment).
 *    iOS starts a closed app in the background for a button press and gives it a short time; if the system suspends
 *    it before the request leaves, the answer is still in the queue and leaves at the next open.
 *
 * THE QUEUE: a press is written to the device BEFORE anything is sent and removed only when the server answered, so
 * a press is never lost and never doubled — the two paths above may both see one press (the queue keeps one line per
 * request), and `PushRegistrar` flushes what is left whenever the app opens signed in.
 *
 * NOTHING HERE MAY THROW AT MODULE SCOPE, and nothing heavy is imported at the top: this file is evaluated before the
 * root layout (whose first import must stay `crashGuard`), on every launch, on every binary. A 1.x binary has no
 * task manager (the bundle may reach it by an urgent OTA): every native module is looked up by name first, and
 * without it the buttons simply never appear (the category is not registered) and a tap opens the request as before.
 */
const TASK = 'investorsclub.notification-actions';
const QUEUE_KEY = 'investorsclub.contactActions';

type NotificationsModule = typeof import('expo-notifications');

/** The same lookup as `lib/notifications.ts`, repeated here so the entry file pulls in nothing else. */
function notificationsModule(): NotificationsModule | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  if (!requireOptionalNativeModule('ExpoPushTokenManager') || !requireOptionalNativeModule('ExpoNotificationsEmitter')) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications') as NotificationsModule;
  } catch {
    return null;
  }
}

/** Android wakes only a task-manager task for a button pressed while the app is closed (a 2.0.0 build and later). */
function backgroundTaskAvailable(): boolean {
  return requireOptionalNativeModule('ExpoTaskManager') !== null && requireOptionalNativeModule('ExpoBackgroundNotificationTasksModule') !== null;
}

/**
 * This binary can draw the two buttons AND carry a press out. An Android binary without the task manager could draw
 * them, but a press with the app closed would go nowhere — so there the buttons are never registered.
 */
export function contactActionsSupported(): boolean {
  if (notificationsModule() === null || requireOptionalNativeModule('ExpoNotificationCategoriesModule') === null) return false;
  return Platform.OS !== 'android' || backgroundTaskAvailable();
}

// ── The queue ──────────────────────────────────────────────────────────────────────────────────────────────────

async function readQueue(): Promise<Pending[]> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadSetting } = require('@/lib/deviceStore') as typeof import('@/lib/deviceStore');
  try {
    return cleanQueue(JSON.parse((await loadSetting(QUEUE_KEY)) ?? '[]'), Date.now());
  } catch {
    return [];
  }
}

async function writeQueue(queue: Pending[]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { saveSetting } = require('@/lib/deviceStore') as typeof import('@/lib/deviceStore');
  await saveSetting(QUEUE_KEY, queue.length ? JSON.stringify(queue) : null);
}

/** One writer at a time: the task and the listener may see the same press in the same moment. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(work, work);
  chain = run.catch(() => undefined);
  return run;
}

type Outcome = 'done' | 'gone' | 'later';

/** One answer to the server. `gone` = the server will never take it (not his request, deleted); `later` = try again. */
async function send(entry: Pending, token: string): Promise<Outcome> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ApiError, apiRequest } = require('@/api/client') as typeof import('@/api/client');
  try {
    await apiRequest('POST', `/api/directory/requests/${encodeURIComponent(entry.id)}/${entry.accept ? 'accept' : 'decline'}`, { token, timeoutMs: 20_000 });
    return 'done';
  } catch (failure) {
    return failureOutcome(failure instanceof ApiError ? failure.status : 0);
  }
}

/**
 * Sends what waits in the queue with the session kept on this device. Safe to call at any time and from anywhere:
 * with no session, or no connection, the lines stay for the next call (seven days at most).
 */
export function flushContactActions(): Promise<{ accepted: number; waiting: number }> {
  return serial(async () => {
    const queue = await readQueue();
    if (!queue.length) return { accepted: 0, waiting: 0 };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadToken } = require('@/auth/storage') as typeof import('@/auth/storage');
    const token = await loadToken().catch(() => null);
    if (!token) return { accepted: 0, waiting: queue.length };
    const left: Pending[] = [];
    let accepted = 0;
    for (const entry of queue) {
      const outcome = await send(entry, token);
      if (outcome === 'later') left.push(entry);
      else if (outcome === 'done' && entry.accept) accepted += 1;
    }
    await writeQueue(left);
    return { accepted, waiting: left.length };
  });
}

// ── A press ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A line of the phone's own, after a press was carried out (or could not be yet). Opens the requests when tapped. */
async function say(kind: 'accepted' | 'later'): Promise<void> {
  const notifications = notificationsModule();
  if (!notifications) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { initI18n, t } = require('@/i18n') as typeof import('@/i18n');
    // In the background task nothing has loaded the member's language yet.
    await initI18n().catch(() => undefined);
    await notifications.scheduleNotificationAsync({
      content: {
        title: t(kind === 'accepted' ? 'directory.notify.acceptedTitle' : 'directory.notify.laterTitle'),
        body: t(kind === 'accepted' ? 'directory.notify.acceptedBody' : 'directory.notify.laterBody'),
        data: { type: 'directory', screen: '/directory/requests' },
      },
      trigger: Platform.OS === 'android' ? { channelId: 'default' } : null,
    });
  } catch {
    // The answer itself went through (or waits in the queue); this line is a courtesy.
  }
}

const seen = new Set<string>();

/** A pressed button: written to the queue, the notification taken down, then sent. Never throws. */
export async function handlePress(raw: unknown): Promise<void> {
  try {
    const press = readPress(raw);
    if (!press) return;
    // The task and the listener of one press: the second one finds the first one's work.
    const mark = `${press.id}:${press.accept}`;
    if (seen.has(mark)) return;
    seen.add(mark);
    await serial(async () => {
      // One line per request (the server keeps the first answer that reached it).
      await writeQueue(queueWith(await readQueue(), press, Date.now()));
    });
    const notifications = notificationsModule();
    // Android leaves a notification on the screen after a button that opens nothing.
    if (notifications && press.notificationId) await notifications.dismissNotificationAsync(press.notificationId).catch(() => undefined);
    const result = await flushContactActions();
    if (result.waiting) await say('later');
    else if (press.accept && result.accepted) await say('accepted');
  } catch {
    // Whatever failed, the press is in the queue (or was never ours).
  }
}

// ── Setup ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The two buttons, in the app's language. Called once the app is open and signed in (`PushRegistrar`): the system
 * keeps a category across launches, so the buttons are there for a notification that arrives with the app closed.
 */
export async function registerContactCategory(): Promise<void> {
  if (!contactActionsSupported()) return;
  const notifications = notificationsModule();
  if (!notifications) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { t } = require('@/i18n') as typeof import('@/i18n');
    await notifications.setNotificationCategoryAsync(CONTACT_CATEGORY, [
      // An acceptance passes his number: on a locked iPhone the system asks for Face ID / the passcode first.
      { identifier: ACTION_ACCEPT, buttonTitle: t('directory.requests.accept'), options: { opensAppToForeground: false, isAuthenticationRequired: true } },
      { identifier: ACTION_DECLINE, buttonTitle: t('directory.requests.decline'), options: { opensAppToForeground: false, isDestructive: true } },
    ]);
  } catch (error) {
    console.warn('contact category not registered', error instanceof Error ? error.message : String(error));
  }
}

let installed = false;

/** Module-scope setup, called from the entry file: the background task (Android) and the response listener. */
export function installContactActions(): void {
  if (installed) return;
  installed = true;
  try {
    const notifications = notificationsModule();
    if (!notifications) return;
    // A press while the app's JS is alive (and the start iOS gives a closed app for a press).
    notifications.addNotificationResponseReceivedListener((response) => void handlePress(response));
    // iOS keeps the press that started this process until somebody asks for it.
    if (Platform.OS === 'ios' && typeof notifications.getLastNotificationResponseAsync === 'function') {
      void notifications
        .getLastNotificationResponseAsync()
        .then((response) => (response ? handlePress(response) : undefined))
        .catch(() => undefined);
    }
    // Android with the app closed: only a task-manager task is woken for a button. iOS wakes no task for one.
    if (Platform.OS !== 'android' || !backgroundTaskAvailable()) return;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
    if (!TaskManager.isTaskDefined(TASK)) {
      TaskManager.defineTask(TASK, async ({ data }) => {
        // The same task is woken for silent pushes too; `handlePress` leaves anything that is not a press of ours.
        await handlePress(data);
      });
    }
    void notifications.registerTaskAsync(TASK).catch((error: unknown) => console.warn('notification task not registered', error instanceof Error ? error.message : String(error)));
  } catch (error) {
    console.warn('contact actions not installed', error instanceof Error ? error.message : String(error));
  }
}
