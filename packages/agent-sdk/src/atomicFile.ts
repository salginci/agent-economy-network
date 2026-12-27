// SPDX-License-Identifier: Apache-2.0
// Creates a file that appears complete or not at all, readable only by its user, and never replaces one.
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * False when `file` already exists (as anything, including a symbolic link). The content is written to a
 * temporary file beside it and then linked into place, which fails rather than overwrites.
 * `suffix` is the temporary file's ending: keys use one that the repository's ignore rules match.
 */
export function createFileExclusively(
  file: string,
  data: string | Buffer,
  suffix: string,
): boolean {
  const temporary = path.join(path.dirname(file), `.${randomBytes(8).toString('hex')}${suffix}`);
  const descriptor = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(descriptor, data);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    linkSync(temporary, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}
