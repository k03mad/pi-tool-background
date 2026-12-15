/* oxlint-disable node/no-sync -- Pi's output callbacks and widget renders are synchronous. */
import {hash, randomUUID} from 'node:crypto';
import {closeSync, fstatSync, mkdirSync, openSync, readSync, unlinkSync, writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';

import {DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateTail} from '@earendil-works/pi-coding-agent';
import {stripTerminalSequences} from '@earendil-works/pi-tui';

export const TAIL_LINES = 20;
const MAX_LINE = 8192;

export const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

export const clean = (value: unknown): string =>
  stripTerminalSequences(String(value))
    .replaceAll('\t', '  ')
    .replaceAll(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, '');

export interface Log {
  path?: string;
  error?: Error;
  open: () => string;
  append: (data: Buffer) => void;
  close: (discard?: boolean) => void;
}

// Short foreground commands need no file. Spill before handoff so the prefix is never lost.
export const createLog = (sessionId: string): Log => {
  const id = /^[a-z0-9][\w.-]*$/i.test(sessionId)
    ? sessionId
    : hash('sha256', sessionId, 'hex').slice(0, 20);

  const dir = path.join(
    process.env['PI_SESSION_TEMP'] || path.join(tmpdir(), id),
    'tool-background',
  );

  let fd: number | undefined;
  let chunks: Buffer[] = [];
  let size = 0;

  const write = (data: Buffer): void => {
    if (fd === undefined) {
      throw new Error('Log is closed');
    }

    for (let offset = 0; offset < data.length;) {
      const n = writeSync(fd, data, offset, data.length - offset);

      if (!n) {
        throw new Error('Empty log write');
      }

      offset += n;
    }
  };

  const log: Log = {
    open() {
      if (log.error) {
        throw log.error;
      }

      if (log.path) {
        return log.path;
      }

      mkdirSync(dir, {recursive: true, mode: 0o700});
      const file = path.join(dir, `${randomUUID()}.log`);
      fd = openSync(file, 'wx', 0o600);
      log.path = file;

      for (const chunk of chunks) {
        write(chunk);
      }

      chunks = [];
      return file;
    },
    append(data) {
      if (log.error) {
        return;
      }

      try {
        size += data.length;

        if (fd === undefined && size <= DEFAULT_MAX_BYTES) {
          chunks.push(data);
        } else {
          if (fd === undefined) {
            log.open();
          }

          write(data);
        }
      } catch (err) {
        log.error = asError(err);
        log.close();
      }
    },
    close(discard = false) {
      chunks = [];

      try {
        if (fd !== undefined) {
          closeSync(fd);
        }

        if (discard && log.path) {
          unlinkSync(log.path);
        }
      } catch (err) {
        log.error ??= asError(err);
      }

      fd = undefined;
    },
  };

  return log;
};

// Keep the raw log intact, but bound unfinished lines and decode split UTF-8 characters once.
export const lineReader = (onLine: (line: string) => void): ((data: Buffer) => string) => {
  const decoder = new StringDecoder('utf8');
  let partial = '';

  return data => {
    const lines = decoder.write(data).split(/\r\n|[\r\n]/);
    lines[0] = partial + (lines[0] ?? '');
    partial = (lines.pop() ?? '').slice(-MAX_LINE);

    for (const line of lines) {
      if (line) {
        onLine(clean(line.slice(-MAX_LINE)));
      }
    }

    return clean(partial);
  };
};

export interface Page {
  start: number;
  end: number;
  size: number;
  lines: string[];
}

// The viewer pins a byte offset, not a line number relative to a moving tail.
export const readRows = (
  file: string | undefined,
  anchor: number | undefined,
  count: number,
): Page => {
  if (!file) {
    throw new Error('Log unavailable');
  }

  const fd = openSync(file, 'r');

  try {
    const {size} = fstatSync(fd);
    const pos = Math.min(anchor ?? size, size);
    const start = count < 0 ? Math.max(0, pos - DEFAULT_MAX_BYTES) : pos;
    const end = count < 0 ? pos : Math.min(size, pos + DEFAULT_MAX_BYTES);
    const buf = Buffer.alloc(end - start);
    const bytes = buf.subarray(0, readSync(fd, buf, 0, buf.length, start));
    const offsets = [0];

    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 13 && bytes[i + 1] === 10) {
        i++;
      }

      if (bytes[i] === 10 || bytes[i] === 13) {
        offsets.push(i + 1);
      }
    }

    if (offsets.at(-1) !== bytes.length) {
      offsets.push(bytes.length);
    }

    const from = count < 0 ? Math.max(0, offsets.length - 1 + count) : 0;
    const to = count < 0 ? offsets.length - 1 : Math.min(count, offsets.length - 1);
    const lines = [];

    for (let i = from; i < to; i++) {
      lines.push(clean(bytes.toString('utf8', offsets[i], offsets[i + 1])));
    }

    return {
      start: start + (offsets[from] ?? 0),
      end: start + (offsets[to] ?? bytes.length),
      size,
      lines,
    };
  } finally {
    closeSync(fd);
  }
};

export const tail = (job: {log: Log}, count = TAIL_LINES, maxBytes = DEFAULT_MAX_BYTES): string => {
  if (!job.log.path) {
    return `(log unavailable: ${job.log.error?.message})`;
  }

  try {
    const page = readRows(job.log.path, undefined, -Math.min(count, DEFAULT_MAX_LINES));
    const text = truncateTail(page.lines.join('\n').trimEnd(), {maxBytes});

    return (
      (page.start || text.truncated ? '[Tail only; full log above]\n' : '') +
      (text.content || '(no output)')
    );
  } catch (err) {
    return `(log unavailable: ${asError(err).message})`;
  }
};
