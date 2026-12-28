// Reads a project from disk. Never writes to it: all experiments happen on copies.
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'venv', '.venv', 'env', '__pycache__', 'dist', 'build',
  '.next', '.expo', 'Pods', 'coverage', 'vendor', '.idea', '.vscode',
]);
const SECRET_FILE = /^\.env|\.(pem|key|p12|pfx|jks|keystore|p8)$|^id_rsa|^credentials.*\.json$|service.?account.*\.json$/i;
const MAX_FILE_BYTES = 5_000_000;

export const LANGUAGES = {
  '.py': 'python',
  '.js': 'node', '.mjs': 'node', '.cjs': 'node', '.jsx': 'node', '.ts': 'node', '.tsx': 'node',
};

export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      // Symlinks are neither isFile nor isDirectory here, so they are never followed.
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && !SECRET_FILE.test(entry.name) && fs.statSync(full).size <= MAX_FILE_BYTES) {
        out.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  return out.sort();
}

export const isTestFile = (file) => Boolean(LANGUAGES[path.extname(file)])
  && /(^|\/)(tests?|__tests__)\/|(^|\/)(test|check|verify)_|(^|\/)conftest\.py$|[._]test\.|\.spec\./.test(file);

export const isReviewable = (file) => Boolean(LANGUAGES[path.extname(file)])
  && !isTestFile(file) && !/\.d\.ts$|\.min\.js$/.test(file);

/** The files a test uses, so it can be judged together with the code it checks. */
export function relatedFiles(file, source, files, read, maxChars = 20_000) {
  const words = new Set(source.match(/[\w-]+/g));
  const stem = (f) => path.posix.basename(f).split('.')[0];
  const found = [];
  let room = maxChars;
  const visit = (candidates) => {
    for (const other of candidates) {
      if (other === file || found.some((f) => f.file === other) || !LANGUAGES[path.extname(other)]) continue;
      if (stem(other) !== 'conftest' && !words.has(stem(other))) continue;
      const text = read(other);
      if (text.length > room) continue;
      room -= text.length;
      found.push({ file: other, text });
      for (const word of text.match(/[\w-]+/g) ?? []) words.add(word);
    }
  };
  visit(files);
  visit(files); // Once more, for files used by the files just added.
  return found;
}

export function copyProject(root, files, dest) {
  for (const file of files) {
    const target = path.join(dest, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
}

const SECRET_TEXT = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
const SECRET_ASSIGNMENT = /((?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*)(["'])([^"'\n]{6,})\2/gi;

export function redact(text) {
  let out = text;
  for (const pattern of SECRET_TEXT) out = out.replace(pattern, '[REDACTED]');
  return out.replace(SECRET_ASSIGNMENT, '$1$2[REDACTED]$2');
}
