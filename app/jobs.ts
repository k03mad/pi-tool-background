import type {BashOperations, BashToolInput, SessionEntry} from '@earendil-works/pi-coding-agent';

import {asError, clean, lineReader, type Log, TAIL_LINES} from './logs.ts';

export interface Args extends BashToolInput {
  name?: string;
  cwd?: string;
  persistent?: boolean;
  wake_on?: string;
}

export type Running = ReturnType<BashOperations['exec']>;

interface ProcessInfo {
  controller: AbortController;
  log: Log;
  started: number;
  lastOutput: number;
  pattern: RegExp | undefined;
}

export interface Child extends ProcessInfo {
  preview?: string | undefined;
  output: ((data: Buffer) => void) | undefined;
}

export interface Job extends ProcessInfo {
  id: string;
  group: number;
  command: string;
  name: string;
  status: string;
  checks: number;
  persistent: boolean;
  matches: string[];
  wakes: number;
  ready: boolean;
  partial?: string;
  partialMatched?: boolean;
  last?: string;
  ended?: number;
  pending?: boolean;
  failed?: boolean;
  warned?: boolean;
  error?: string;
  done?: Promise<void>;
}

export interface State {
  sessionId: string;
  jobs: Map<string, Job>;
  next: number;
  group: number;
  changed?: ((job?: Job) => void) | undefined;
}

const HANDOVER = Symbol.for('tool-background.reload.v1');

const host = globalThis as typeof globalThis & {
  [HANDOVER]?: Map<string, {state: State; release: () => void}>;
};

const RELOAD_GRACE_MS = 60_000;
export const MAX_WAKES = 10;
const MAX_NAME = 60;

export const displayId = (id: string): string => String(id).replace(/^(?:bg|#)?(\d+)$/i, '#$1');
export const isRunning = (job: Job): boolean => job.status === 'running';

export const jobName = (args: {name?: unknown; command?: unknown}): string =>
  clean(
    String(args.name ?? '').trim() ||
      String(args.command ?? '')
        .trim()
        .split('\n')[0],
  ).slice(0, MAX_NAME);

export const duration = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours) {
    return `${hours}h${minutes % 60 ? `${minutes % 60}m` : ''}`;
  }

  if (minutes) {
    return `${minutes}m${seconds % 60 ? `${seconds % 60}s` : ''}`;
  }

  return `${seconds}s`;
};

export const elapsed = (job: Job): string => duration((job.ended ?? Date.now()) - job.started);

export const summary = (job: Job): string =>
  [
    `${displayId(job.id)} ${job.name} [${job.status}, ${elapsed(job)}]`,
    `Command: ${job.command}`,
    `Log: ${job.log.path ?? 'unavailable'}`,
    job.error,
    job.log.error && `Log incomplete: ${job.log.error.message}`,
  ]
    .filter(Boolean)
    .join('\n');

export const findJob = (state: State, id: string): Job => {
  const job = state.jobs.get(displayId(id.trim()).replace('#', 'bg'));

  if (!job) {
    throw new Error(`Unknown background job: ${id}`);
  }

  return job;
};

const settle = async (state: State, job: Job, child: Child, running: Running): Promise<void> => {
  try {
    const {exitCode} = await running;
    job.status = `exit ${exitCode}`;
    job.failed = exitCode !== 0;
  } catch (err) {
    const error = asError(err);
    const timeout = /^timeout:([\d.]+)/u.exec(error.message);
    job.failed = !child.controller.signal.aborted;

    if (child.controller.signal.aborted) {
      job.status = 'stopped';
    } else if (timeout) {
      job.status = `timeout ${timeout[1]}s`;
    } else {
      job.status = 'failed';
      job.error = error.message;
    }
  } finally {
    job.log.close();
    job.ended = Date.now();
    job.pending = true;
    job.matches = [];
    job.partial = '';
    child.output = undefined;
    state.changed?.(job);
  }
};

export const track = (state: State, args: Args, child: Child, running: Running): Job => {
  const id = `bg${state.next++}`;
  const {controller, log, started, lastOutput, pattern} = child;

  const job: Job = {
    id,
    group: state.group,
    command: args.command,
    name: jobName(args),
    controller,
    log,
    status: 'running',
    started,
    lastOutput,
    checks: 0,
    persistent: Boolean(args.persistent),
    pattern,
    matches: [],
    wakes: 0,
    ready: false,
  };

  const read = lineReader(line => {
    if (line.trim()) {
      job.last = line;
    }

    if (pattern && job.wakes < MAX_WAKES && !job.partialMatched && pattern.test(line)) {
      job.matches.push(line);

      if (job.matches.length > TAIL_LINES) {
        job.matches.shift();
      }

      job.ready = true;
    }

    job.partialMatched = false;
  });

  child.output = (data): void => {
    job.lastOutput = child.lastOutput;
    job.checks = 0;
    job.partial = read(data);
  };

  if (child.preview) {
    job.last = child.preview;
  }

  state.jobs.set(id, job);

  job.done = settle(state, job, child, running);

  state.changed?.();
  return job;
};

export const restoreNumber = (state: State, entries: SessionEntry[]): void => {
  for (const entry of entries) {
    if (entry.type !== 'message') {
      continue;
    }

    const msg = entry.message;

    if (msg.role !== 'toolResult' || msg.isError) {
      continue;
    }

    const details = msg.details as {id?: string; backgroundId?: string} | undefined;
    let id: string | undefined;

    if (msg.toolName === 'bg_run') {
      id = details?.id;
    }

    if (msg.toolName === 'bash') {
      const first = msg.content[0];

      id =
        details?.backgroundId ??
        /moved to the background as ((?:bg|#)\d+)\b/u.exec(
          first?.type === 'text' ? first.text : '',
        )?.[1];
    }

    const n = Number(/^(?:bg|#)(\d+)$/u.exec(id ?? '')?.[1]);

    if (Number.isSafeInteger(n)) {
      state.next = Math.max(n + 1, state.next);
    }
  }
};

export const startSession = (sessionId: string): State => {
  const saved = host[HANDOVER]?.get(sessionId);

  if (saved) {
    saved.release();
    return saved.state;
  }

  return {sessionId, jobs: new Map(), next: 1, group: 0};
};

export const endSession = (state: State, reload: boolean): void => {
  state.changed = undefined;

  const stop = (): void => {
    for (const job of state.jobs.values()) {
      if (isRunning(job)) {
        job.controller.abort();
      }
    }
  };

  if (!reload) {
    return stop();
  }

  // Only process state survives reload. The new session supplies fresh Pi and UI callbacks.
  host[HANDOVER] ??= new Map();
  const saved = host[HANDOVER];

  const abandon = (): void => {
    saved.get(state.sessionId)?.release();
    stop();
  };

  const timer = setTimeout(abandon, RELOAD_GRACE_MS);

  const release = (): void => {
    clearTimeout(timer);
    process.off('exit', abandon);
    saved.delete(state.sessionId);
  };

  timer.unref();
  process.once('exit', abandon);
  saved.set(state.sessionId, {state, release});
};
