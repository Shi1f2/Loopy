// Tells the user's phone that a run ended. Holds counts and the project name, nothing else.
import { sendNotification } from 'web-push';
import { retry } from './util.js';

/** Addresses come from the database, so only the real push services are ever contacted. */
export function isPushService(endpoint) {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username, password } = new URL(endpoint);
  if (protocol !== 'https:' || port || username || password) return false;
  return hostname === 'fcm.googleapis.com'
    || ['.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com'].some((end) => hostname.endsWith(end));
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function toMessage({ runId, project, status, findings = [] }) {
  const number = (wanted) => findings.filter((f) => f.status === wanted).length;
  const fakes = findings.filter((f) => f.status === 'proven' && f.kind === 'workaround').length;
  const counts = [
    count(number('proven') - fakes, 'proven bug', 'proven bugs'),
    ...(fakes ? [count(fakes, "test that can't fail", "tests that can't fail")] : []),
    `${number('unproven')} not proven`,
    count(number('opinion'), 'workaround', 'workarounds'),
  ].join(', ');
  const body = {
    finished: `Finished: ${counts}.`,
    stopped: `Stopped: ${counts}.`,
    failed: 'The review could not finish. Open Loopy to see why.',
  }[status];
  return { title: `Loopy: ${project}`, body, runId };
}

/** Never throws: a missed notification must not disturb anything else. */
export function createNotifier({ db, push, send = sendNotification, log = () => {}, retryMs = 2000 }) {
  if (!push) return async () => {};
  const vapidDetails = { subject: push.subject, publicKey: push.publicKey, privateKey: push.privateKey };
  const options = { vapidDetails, TTL: 24 * 60 * 60, timeout: 10_000 };

  async function sendOne({ id, endpoint, keys }, payload, signal) {
    if (!isPushService(endpoint)) {
      log('Skipped a notification address that is not a known push service.');
      return;
    }
    let tries = 0;
    await retry(async () => {
      tries++;
      try {
        await send({ endpoint, keys }, payload, options);
      } catch (error) {
        if ([404, 410].includes(error.statusCode)) return db.deleteSubscription(id); // This phone is gone.
        const temporary = !error.statusCode || error.statusCode === 429 || error.statusCode >= 500;
        throw Object.assign(error, { permanent: !temporary || tries >= 3 });
      }
    }, { signal, firstDelay: retryMs });
  }

  return async (run, signal) => {
    try {
      const payload = JSON.stringify(toMessage(run));
      const results = await Promise.allSettled((await db.subscriptions()).map((s) => sendOne(s, payload, signal)));
      for (const { reason } of results) if (reason) log(`A notification could not be sent: ${reason.message}`);
    } catch (error) {
      log(`Notifications could not be sent: ${error.message}`);
    }
  };
}
