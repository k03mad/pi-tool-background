import type {BashOperations, SessionEntry} from '@earendil-works/pi-coding-agent';
import {type Static, Type} from 'typebox';

import {asError, clean, createLog, lineReader, type Log, TAIL_LINES} from './logs.ts';

export type Args = Static<typeof runParams>;

type Running = ReturnType<BashOperations['exec']>;

interface Spawn {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv | undefined;
}

export interface Job {
  controller: AbortController;
  log: Log;
  started?: number;
  dependencies?: Job[];
  runOnFailure?: boolean;
  skippedBy?: Job;
  spawn?: Spawn;
  lastOutput: number;
  pattern: RegExp | undefined;
  last?: string;
  id: string;
  group: number;
  command: string;
  name: string;
  status: 'waiting' | 'running' | 'skipped' | 'stopped' | 'failed' | `exit ${number | null}`;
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
  command: Type.String({
    minLength: 1,
    description:
      'Keep stdout/stderr unredirected for automatic logging, live output and accurate silence alerts.',
  }),
  name: Type.Optional(Type.String({description: 'Job label, 3–5 words'})),
  cwd: Type.Optional(Type.String({description: 'Absolute or relative to session cwd'})),
  depends_on: Type.Optional(
    Type.Array(Type.String(), {
      description:
        'Wait for existing non-persistent jobs to succeed. Use instead of manual synchronization.',
    }),
  ),
  on_failure: Type.Optional(
    Type.String({
      enum: ['skip', 'run'],
      description: 'Skip by default. Run after failures, but never after stops or skips.',
    }),
  ),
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

export const displayId = (id: string, prefix = '#'): string =>
  String(id).replace(/^(?:bg:?|#)?(\d+)$/i, `${prefix}$1`);

export const isRunning = (job: Job): boolean => job.status === 'running';

export const isActive = (job: Job): boolean => isRunning(job) || job.status === 'waiting';

const ids = (jobs: Job[], prefix?: string): string =>
  jobs.map(job => displayId(job.id, prefix)).join(', ');

export const jobStatus = (job: Job, prefix?: string): string => {
  if (job.status === 'waiting') {
    const pending = job.dependencies?.filter(parent => isActive(parent)) ?? [];
    return `waiting for ${ids(pending, prefix)}`;
  }

  if (job.skippedBy) {
    const parent = job.skippedBy;
    return `skipped: ${displayId(parent.id, prefix)} ${parent.status}`;
  }

  return job.status === 'stopped' && job.controller.signal.reason === USER_STOP
    ? USER_STOP
    : job.status;
};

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

export const elapsed = (job: Job): string =>
  job.started === undefined ? '' : duration((job.ended ?? Date.now()) - job.started);

export const summary = (job: Job, command = job.command): string =>
  [
    `${displayId(job.id)} ${job.name} [${[jobStatus(job), elapsed(job)].filter(Boolean).join(', ')}]`,
    job.dependencies?.length &&
      `Depends on: ${ids(job.dependencies)}${job.runOnFailure ? ' (run on failure)' : ''}`,
    command && `Command: ${command}`,
    (job.started !== undefined || isActive(job)) && `Log: ${job.log.path}`,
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

const complete = (job: Job): void => {
  delete job.spawn;
  job.log.close();
  job.ended = Date.now();
  job.pending = true;
  job.matches = [];
  job.partial = '';
};

export const stopJob = (state: State, job: Job, reason?: string): void => {
  job.controller.abort(reason);

  if (job.status === 'waiting') {
    job.status = 'stopped';
    complete(job);
    state.changed?.(job);
  }
};

const settle = async (state: State, job: Job, running: Running): Promise<void> => {
  try {
    const {exitCode} = await running;
    job.controller.signal.throwIfAborted();
    job.status = `exit ${exitCode}`;
    job.failed = exitCode !== 0;
  } catch (err) {
    job.failed = !job.controller.signal.aborted;
    job.status = job.failed ? 'failed' : 'stopped';

    if (job.failed) {
      job.error = asError(err).message;
    }
  } finally {
    complete(job);
    state.changed?.(job);
  }
};

const createJob = (state: State, args: Args, controller = new AbortController()): Job => ({
  controller,
  log: createLog(state.sessionId),
  runOnFailure: args.on_failure === 'run',
  lastOutput: 0,
  pattern: undefined,
  id: `bg${state.next++}`,
  group: state.group,
  command: args.command,
  name: jobName(args),
  status: 'waiting',
  checks: 0,
  persistent: Boolean(args.persistent),
  matches: [],
  wakes: 0,
  ready: false,
});

export const track = (state: State, args: Args, pattern: RegExp | undefined, spawn: Spawn): Job => {
  if (!state.changed) {
    throw new Error('Background session is not active.');
  }

  const dependencies = [...new Set(args.depends_on?.map(id => findJob(state, id)))];
  const service = dependencies.find(job => job.persistent);

  if (service) {
    throw new Error(`Cannot depend on persistent job ${displayId(service.id)}.`);
  }

  const job = createJob(state, args);
  job.spawn = spawn;
  job.dependencies = dependencies;
  job.pattern = pattern;

  state.jobs.set(job.id, job);
  state.changed();

  // an immediate skip is reported by bg_run itself
  if (job.skippedBy) {
    job.pending = false;
  }

  return job;
};

export const capture = (job: Job): ((data: Buffer) => void) => {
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

  return data => {
    job.lastOutput = Date.now();
    job.log.append(data);
    job.checks = 0;
    job.partial = read(data);
  };
};

const launch = (job: Job, spawn: Spawn, exec: BashOperations['exec']): Running => {
  job.log.open();
  job.started = Date.now();
  job.lastOutput = job.started;

  return exec(spawn.command, spawn.cwd, {
    ...(spawn.env && {env: spawn.env}),
    signal: job.controller.signal,
    onData: capture(job),
  });
};

export const adopt = (
  state: State,
  command: string,
  started: number,
  controller: AbortController,
  running: Running,
): Job => {
  const job = createJob(state, {command}, controller);
  job.log.open();
  job.started = started;
  job.lastOutput = Date.now();
  job.status = 'running';
  job.done = settle(state, job, running);
  state.jobs.set(job.id, job);
  state.changed?.();
  return job;
};

export const advance = (state: State, exec: BashOperations['exec']): void => {
  // parents precede their children in the map, so skips propagate in one pass
  for (const job of state.jobs.values()) {
    if (job.status !== 'waiting' || !job.spawn) {
      continue;
    }

    const parents = job.dependencies ?? [];

    const blocker = parents.find(
      parent =>
        parent.status === 'stopped' ||
        parent.status === 'skipped' ||
        (parent.failed && !job.runOnFailure),
    );

    if (blocker) {
      job.status = 'skipped';
      job.skippedBy = blocker;
      complete(job);
    } else if (!parents.some(parent => isActive(parent))) {
      const {spawn} = job;
      delete job.spawn;
      job.status = 'running';
      job.done = settle(state, job, Promise.try(launch, job, spawn, exec));
    }
  }
};

export const restoreNumber = (state: State, entries: SessionEntry[]): void => {
  for (const entry of entries) {
    if (entry.type !== 'message') {
      continue;
    }

    const msg = entry.message;

    if (
      msg.role !== 'toolResult' ||
      (msg.toolName !== 'bg_run' && msg.toolName !== 'bash') ||
      msg.isError
    ) {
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
  state.changed = undefined;

  const stop = (): void => {
    for (const job of state.jobs.values()) {
      if (isActive(job)) {
        stopJob(state, job);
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
