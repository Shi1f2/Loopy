// Runs AI-written tests inside a Docker container: no internet, no passwords,
// limited memory, and only a throwaway copy of the project visible.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TEST_FILE = { python: 'test_loopy_proof.py', node: 'loopy_proof.test.tsx' };

const TEST_COMMAND = {
  python: ['python', '-m', 'pytest', '-q', '-c', '/dev/null', '--rootdir=/work', '-p', 'no:cacheprovider', TEST_FILE.python],
  // tsx runs TypeScript and React files directly and understands "@/..." imports.
  node: ['/opt/tsx/node_modules/.bin/tsx', '--test', '--test-force-exit', TEST_FILE.node],
};

// A pretend browser page, so tests can use window, document and React screens.
// Style files mean nothing to Node, so they load as empty files.
const DOM_SETUP = "import{registerHooks}from'node:module';registerHooks({load:(url,context,next)=>url.split('?')[0].endsWith('.css')?{format:'commonjs',source:'',shortCircuit:true}:next(url,context)});import{GlobalRegistrator}from'@happy-dom/global-registrator';GlobalRegistrator.register({url:'http://localhost/'});globalThis.IS_REACT_ACT_ENVIRONMENT=true;";

const TSCONFIG = 'tsconfig.loopy.json';

export function addTest(dir, language, test) {
  // Kept on the test's first line, so line numbers in errors still match.
  const setup = language === 'node' ? "import '/opt/dom/setup.mjs'; " : '';
  fs.writeFileSync(path.join(dir, TEST_FILE[language]), setup + test);
  if (language !== 'node') return;
  // Next.js projects leave React syntax unconverted, so convert it here.
  const base = fs.existsSync(path.join(dir, 'tsconfig.json')) ? { extends: './tsconfig.json' } : {};
  fs.writeFileSync(path.join(dir, TSCONFIG), JSON.stringify({ ...base, compilerOptions: { jsx: 'react-jsx' } }));
}

function run(command, args, { timeoutMs, onTimeout, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    let timedOut = false;
    const collect = (chunk) => { output = (output + chunk).slice(-20_000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const stop = () => { onTimeout?.(); child.kill(); };
    const timer = timeoutMs && setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    child.on('error', (error) => { cleanup(); reject(error); });
    child.on('close', (code) => { cleanup(); resolve({ code, output, timedOut }); });
  });
}

function dockerfile(language, has) {
  if (language === 'python') {
    return ['FROM python:3.12-slim', 'RUN pip install --no-cache-dir pytest',
      ...(has('requirements.txt') ? ['COPY requirements.txt /tmp/requirements.txt', 'RUN pip install --no-cache-dir -r /tmp/requirements.txt'] : []),
      'WORKDIR /work'].join('\n');
  }
  // Packages go in /node_modules; Node looks there because it is above /work.
  return ['FROM node:24-slim', 'RUN npm install --prefix /opt/tsx --no-audit --no-fund tsx@4',
    ...(has('package.json') ? [`COPY package.json ${has('package-lock.json') ? 'package-lock.json ' : ''}/`,
      `RUN cd / && npm ${has('package-lock.json') ? 'ci' : 'install'} --ignore-scripts --no-audit --no-fund`] : []),
    'RUN npm install --prefix /opt/dom --no-audit --no-fund @happy-dom/global-registrator@20',
    `RUN echo "${DOM_SETUP}" > /opt/dom/setup.mjs`,
    'WORKDIR /work'].join('\n');
}

export async function buildImage(root, language, signal) {
  const has = (file) => fs.existsSync(path.join(root, file));
  const recipe = dockerfile(language, has);
  const hash = createHash('sha256').update(recipe);
  const context = fs.mkdtempSync(path.join(os.tmpdir(), 'loopy-image-'));
  try {
    fs.writeFileSync(path.join(context, 'Dockerfile'), recipe);
    for (const file of ['requirements.txt', 'package.json', 'package-lock.json']) {
      if (!has(file)) continue;
      fs.copyFileSync(path.join(root, file), path.join(context, file));
      hash.update(fs.readFileSync(path.join(root, file)));
    }
    const tag = `loopy-${language}:${hash.digest('hex').slice(0, 16)}`;
    const result = await run('docker', ['build', '-q', '-t', tag, context], { timeoutMs: 20 * 60_000, signal });
    if (result.code !== 0) throw new Error(`could not prepare the ${language} test box:\n${result.output.slice(-1500)}`);
    return tag;
  } finally {
    fs.rmSync(context, { recursive: true, force: true });
  }
}

/** Runs one command in a fresh box. `mounts` puts extra files over the project, as [from, to] pairs. */
export async function runInBox({ image, dir, command, mounts = [], timeoutMs = 60_000, signal }) {
  const name = `loopy-${randomUUID()}`;
  const user = process.getuid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
  const result = await run('docker', [
    // On Windows, WSL saves a 1.5 GB file for every crash in a box and can fill the disk. A core limit of 1 stops that (0 does not).
    'run', '--rm', '--name', name, '--network', 'none', '--memory', '1g', '--cpus', '1', '--ulimit', 'core=1:1',
    '--pids-limit', '256', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', ...user,
    '-e', 'PYTHONDONTWRITEBYTECODE=1', '-e', 'HOME=/tmp', '-e', `TSX_TSCONFIG_PATH=/work/${TSCONFIG}`,
    '--mount', `type=bind,source=${dir},target=/work`,
    ...mounts.flatMap(([from, to, mode = 'readonly']) => ['--mount', `type=bind,source=${from},target=${to}${mode ? `,${mode}` : ''}`]),
    image, ...command,
  ], { timeoutMs, signal, onTimeout: () => spawn('docker', ['kill', name], { stdio: 'ignore', windowsHide: true }) });
  // 125-127 mean Docker itself failed, which says nothing about the code under test.
  if (!result.timedOut && !signal?.aborted && [125, 126, 127].includes(result.code)) {
    throw new Error(`test box failed to start: ${result.output.slice(-500)}`);
  }
  return { passed: result.code === 0, code: result.code, timedOut: result.timedOut, output: result.output };
}

export function runTest({ language, ignoreConftest = false, ...options }) {
  const command = [...TEST_COMMAND[language], ...(ignoreConftest && language === 'python' ? ['--noconftest'] : [])];
  return runInBox({ ...options, command });
}
