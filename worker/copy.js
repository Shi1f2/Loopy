// Reviews only ever see a throwaway copy. The original project is read, never changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyProject, listFiles } from '../src/project.js';
import { PlainError } from './util.js';

// The engine's own temp folders start with "loopy-run-" and "loopy-image-". This must stay
// different, or cleaning up could hit a review started by hand.
export const COPY_PREFIX = 'loopy-worker-copy-';

export function deleteCopy(dir) {
  if (!path.basename(dir).startsWith(COPY_PREFIX)) throw new Error('refusing to delete a folder Loopy did not make');
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export function makeCopy(folder, tempDir = os.tmpdir()) {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new PlainError("The project's folder can't be found on your laptop. Check its path in loopy.config.json.");
  }
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(tempDir, COPY_PREFIX));
    copyProject(folder, listFiles(folder), dir);
    return dir;
  } catch (error) {
    if (dir) deleteCopy(dir);
    if (error.code === 'ENOSPC') throw new PlainError("Your laptop's disk is full, so the project could not be copied. Free some space, then try again.");
    throw new Error(`The project could not be copied: ${error.message}`);
  }
}

/** Removes copies left by a crash. Only call this when no other worker is running. */
export function removeLeftoverCopies(tempDir = os.tmpdir(), log = () => {}) {
  for (const entry of fs.readdirSync(tempDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(COPY_PREFIX)) continue;
    try {
      deleteCopy(path.join(tempDir, entry.name));
      log(`Removed a leftover copy: ${entry.name}`);
    } catch (error) {
      log(`Could not remove a leftover copy: ${error.message}`);
    }
  }
}
