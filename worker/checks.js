// Looks whether everything a review needs is running. The messages are shown on the phone.
import { execFile } from 'node:child_process';
import { PlainError } from './util.js';

export async function checkModel({ url, name, key }, { signal, realFetch = fetch } = {}) {
  let res;
  try {
    const timeout = AbortSignal.timeout(10_000);
    res = await realFetch(`${url.replace(/\/$/, '')}/models`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new PlainError("The AI model isn't running on your laptop. Open Ollama there, then try again.");
  }
  if (!res.ok) throw new PlainError(`The AI model on your laptop answered with an error (${res.status}). Restart Ollama there, then try again.`);
  const list = await res.json().catch(() => null);
  // Ollama adds ":latest" to names. Servers that list nothing get the benefit of the doubt.
  if (Array.isArray(list?.data) && !list.data.some(({ id }) => id === name || id === `${name}:latest`) && list.data.length) {
    throw new PlainError(`The AI model "${name}" isn't installed on your laptop. Check the model name in loopy.config.json.`);
  }
}

export function checkDocker({ signal, command = 'docker' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, ['version', '--format', '{{.Server.Version}}'], { timeout: 20_000, windowsHide: true, signal }, (error, stdout) => {
      if (!error && stdout.trim()) resolve();
      else reject(new PlainError("Docker isn't running on your laptop. Open Docker Desktop there, wait until it says it is running, then try again."));
    });
  });
}

export async function checkReady(model, signal) {
  await checkModel(model, { signal });
  await checkDocker({ signal });
}
