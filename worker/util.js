// Small helpers shared by the worker's parts.

/** An error whose message is meant for the user, not for a programmer. */
export class PlainError extends Error {}

/** Waits, but returns early (without an error) when the signal fires. */
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Keeps trying while the problem looks temporary (bad wifi, server down, signed out).
 * Errors marked `permanent` are thrown at once. Always tries at least once, even if
 * the signal has already fired.
 */
export async function retry(fn, { signal, firstDelay = 2000, maxDelay = 30_000, onError = () => {} } = {}) {
  for (let delay = firstDelay; ; delay = Math.min(delay * 2, maxDelay)) {
    try {
      return await fn();
    } catch (error) {
      if (error.permanent) throw error;
      onError(error);
      await sleep(delay, signal);
      if (signal?.aborted) throw error;
    }
  }
}

/** Runs fn again and again until the signal fires. Errors are reported, never thrown. */
export async function every(ms, fn, { signal, onError }) {
  while (!signal.aborted) {
    try { await fn(); } catch (error) { onError(error); }
    await sleep(ms, signal);
  }
}

/** For the terminal: AI-written text must not be able to send control codes to it. */
export const printable = (text) => String(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ');
