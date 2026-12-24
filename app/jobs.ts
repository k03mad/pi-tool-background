import type {BashOperations, SessionEntry} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';

import {asError, clean, createLog, lineReader, type Log, TAIL_LINES} from './logs.ts';

export type Args = Static<typeof runParams>;

type Running = ReturnType<BashOperations['exec']>;

export interface Job {
  controller: AbortController;
  log: Log;
  started: number;
  lastOutput: number;
  pattern: RegExp | undefined;
  last?: string;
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
export const USER_STOP = 'stopped by user';

export const runParams = Type.Object({
  command: Type.String({minLength: 1, description: 'Leave output unredirected for tracking.'}),
  name: Type.Optional(Type.String({description: 'Job label, 3–5 words'})),
  cwd: Type.Optional(Type.String({description: 'Absolute or relative to session cwd'})),
  wake_on: Type.Optional(
    Type.String({
      description: `Output line regex; up to ${MAX_WAKES} wake-ups`,
    }),
  ),
  persistent: Type.Optional(
    Type.Boolean({
      description:
        'For services: silence checks stop after wake_on matches, or immediately if unset.',
    }),
  ),
});

export const displayId = (id: string): string => String(id).replace(/^(?:bg|#)?(\d+)$/i, '#$1');
export const isRunning = (job: Job): boolean => job.status === 'running';

export const jobStatus = (job: Job): string =>
  job.status === 'stopped' && job.controller.signal.reason === USER_STOP ? USER_STOP : job.status;

export const commandPreview = (command: string): string => {
  const text = clean(command.replaceAll(/\s+/gu, ' ')).trim();
  const chars = [...text];
  return chars.length > 150 ? `${chars.slice(0, 149).join('').trimEnd()}…` : text;
};

export const jobName = (args: {name?: unknown; command?: unknown}): string =>
  clean(String(args.name ?? '')).trim() || commandPreview(String(args.command ?? ''));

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

export const summary = (job: Job, command = job.command): string =>
  [
    `${displayId(job.id)} ${job.name} [${jobStatus(job)}, ${elapsed(job)}]`,
    command && `Command: ${command}`,
    `Log: ${job.log.path}`,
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

const settle = async (state: State, job: Job, running: Running): Promise<void> => {
  try {
    const {exitCode} = await running;
    job.status = `exit ${exitCode}`;
    job.failed = exitCode !== 0;
  } catch (err) {
    job.failed = !job.controller.signal.aborted;
    job.status = job.failed ? 'failed' : 'stopped';

    if (job.failed) {
      job.error = asError(err).message;
    }
  } finally {
    job.log.close();
    job.ended = Date.now();
    job.pending = true;
    job.matches = [];
    job.partial = '';
    state.changed?.(job);
  }
};

export const track = (
  state: State,
  args: Args,
  pattern: RegExp | undefined,
  run: (signal: AbortSignal, onData: (data: Buffer) => void) => Running,
): Job => {
  const log = createLog(state.sessionId);
  const started = Date.now();

  const job: Job = {
    controller: new AbortController(),
    log,
    started,
    lastOutput: started,
    pattern,
    id: `bg${state.next++}`,
    group: state.group,
    command: args.command,
    name: jobName(args),
    status: 'running',
    checks: 0,
    persistent: Boolean(args.persistent),
    matches: [],
    wakes: 0,
    ready: false,
  };

  const read = lineReader(line => {
    if (line.trim()) {
      job.last = line;
    }

    if (job.pattern && job.wakes < MAX_WAKES && !job.partialMatched && job.pattern.test(line)) {
      job.matches.push(line);

      if (job.matches.length > TAIL_LINES) {
        job.matches.shift();
      }

      job.ready = true;
    }

    job.partialMatched = false;
  });

  const running = run(job.controller.signal, data => {
    job.lastOutput = Date.now();
    log.append(data);
    job.checks = 0;
    job.partial = read(data);
  });

  state.jobs.set(job.id, job);
  job.done = settle(state, job, running);

  state.changed?.();
  return job;
};

export const restoreNumber = (state: State, entries: SessionEntry[]): void => {
  for (const entry of entries) {
    if (entry.type !== 'message') {
      continue;
    }

    const msg = entry.message;

    if (msg.role !== 'toolResult' || msg.toolName !== 'bg_run' || msg.isError) {
      continue;
    }

    const details = msg.details as {id: string} | undefined;
    const n = Number(/^bg(\d+)$/u.exec(details?.id ?? '')?.[1]);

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
