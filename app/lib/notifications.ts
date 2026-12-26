import {DEFAULT_MAX_BYTES, type ExtensionAPI, truncateTail} from '@earendil-works/pi-coding-agent';

import {
  commandPreview,
  displayId,
  duration,
  elapsed,
  isRunning,
  type Job,
  jobStatus,
  MAX_WAKES,
  type State,
  summary,
  USER_STOP,
} from './jobs.ts';
import {tail, TAIL_LINES} from './logs.ts';

export interface Row {
  kind: 'success' | 'stopped' | 'skipped' | 'error' | 'warning' | 'match';
  id: string;
  name: string;
  status: string;
  last?: string | undefined;
}

const MINUTE = 60_000;
const HOLD_MS = 2 * MINUTE;
const CHECKS = [10, 30];
const REPEAT_MINUTES = 60;
const TAIL_NOTICE_BYTES = 64;
const BATCH_MS = 1000;
const MAX_PREVIEW = 500;

const threshold = (checks: number): number =>
  (CHECKS[checks] ?? (checks - CHECKS.length + 1) * REPEAT_MINUTES) * MINUTE;

const watched = (job: Job): boolean =>
  isRunning(job) &&
  !job.controller.signal.aborted &&
  (!job.persistent || (Boolean(job.pattern) && !job.ready));

export const silence = (job: Job, now: number): string | undefined =>
  watched(job) && now - job.lastOutput >= threshold(0) ? duration(now - job.lastOutput) : undefined;

const send = (pi: ExtensionAPI, rows: Row[], text: string, triggerTurn = true): void => {
  let content = text;

  if (truncateTail(content).truncated) {
    const statuses = rows.map(item => `${item.id} ${item.name}: ${item.status}`).join('\n');
    const header = `${statuses}\n[Truncated; see bg_status for full log paths]\n`;

    content =
      header +
      truncateTail(content, {
        maxBytes: Math.max(0, DEFAULT_MAX_BYTES - Buffer.byteLength(header)),
      }).content;
  }

  const details = {
    rows,
    // compact representation for session-memory
    summary: rows.map(item => `${item.id} ${item.name} — ${item.status}`).join('\n'),
  };

  pi.sendMessage(
    {customType: 'background-job', display: true, details, content},
    {triggerTurn, deliverAs: 'steer'},
  );
};

const row = (job: Job, kind: Row['kind'], status: string, last?: string): Row => ({
  kind,
  id: displayId(job.id),
  name: job.name,
  status,
  last: last?.slice(-MAX_PREVIEW),
});

const report = (job: Job): string => {
  const command = commandPreview(job.command);
  return summary(job, command === job.name ? '' : command);
};

const resultKind = (job: Job): Row['kind'] => {
  if (job.status === 'stopped' || job.status === 'skipped') {
    return job.status;
  }

  if (job.failed || job.log.error) {
    return 'error';
  }

  return job.persistent ? 'warning' : 'success';
};

const finish = (pi: ExtensionAPI, jobs: Job[], others: Job[] = []): void => {
  const rows = [];
  const reports = [];
  const budget = Math.floor(DEFAULT_MAX_BYTES / jobs.length);
  let triggerTurn = false;

  for (const job of jobs) {
    job.pending = false;
    const kind = resultKind(job);
    const status = jobStatus(job);

    if (kind === 'skipped') {
      rows.push(row(job, kind, status));
      reports.push(`Background job ${report(job)}`);
      continue;
    }

    triggerTurn ||= kind !== 'stopped' || status === USER_STOP;

    const outcome =
      status === USER_STOP
        ? `stopped by the user: ${report(job)}\nDo not wait for this job or restart it unless explicitly requested. Continue any remaining work that does not depend on it.`
        : `finished: ${report(job)}`;

    const description = `Background job ${job.persistent ? '(persistent) ' : ''}${outcome}`;

    if (job.started === undefined) {
      rows.push(row(job, kind, status, job.error));
      reports.push(description);
      continue;
    }

    const header = `${description}\nLast lines:\n`;

    const text = tail(
      job,
      TAIL_LINES,
      Math.max(0, budget - Buffer.byteLength(header) - TAIL_NOTICE_BYTES),
    );

    const last = job.error || job.log.error?.message || text.split('\n').at(-1);
    rows.push(row(job, kind, `${status} · ${elapsed(job)}`, last));
    reports.push(header + text);
  }

  if (others.length > 0) {
    reports.push(`Still running: ${others.map(job => displayId(job.id)).join(', ')}.`);
  }

  send(pi, rows, reports.join('\n\n'), triggerTurn);
};

const matches = (pi: ExtensionAPI, job: Job): void => {
  if (!job.pattern || job.wakes >= MAX_WAKES) {
    return;
  }

  // Some servers flush a readiness prompt without a newline.
  if (job.partial && !job.partialMatched && job.pattern.test(job.partial)) {
    job.partialMatched = true;
    job.ready = true;
    job.matches.push(job.partial);
  }

  if (job.matches.length === 0) {
    return;
  }

  const hits = job.matches.slice(-TAIL_LINES);
  job.matches = [];
  const capped = ++job.wakes === MAX_WAKES;

  send(
    pi,
    [row(job, 'match', 'matched', hits.at(-1))],
    `Background job ${displayId(job.id)} ${job.name} matched ${job.pattern} (still running):\n${hits.join('\n')}${capped ? `\nReached ${MAX_WAKES} wake-ups. Further matches will not trigger a turn.` : ''}`,
  );
};

const watchdog = (pi: ExtensionAPI, due: Job[], now: number): void => {
  if (due.length === 0) {
    return;
  }

  const rows = [];
  const reports = [];

  for (const job of due) {
    const quiet = silence(job, now);
    const previous = job.checks;

    do {
      job.checks++;
    } while (now - job.lastOutput >= threshold(job.checks));

    const next = duration(job.lastOutput + threshold(job.checks) - now);
    rows.push(row(job, 'warning', `silent for ${quiet}`));

    reports.push(
      `No output for ${quiet}: ${report(job)}\nPrevious silence checks: ${previous}. Next check in ${next}.`,
    );
  }

  send(
    pi,
    rows,
    `${reports.join(
      '\n\n',
    )}\nCheck for progress. Investigate and stop stuck jobs if appropriate; leave healthy jobs running.`,
  );
};

const independent = (job: Job): boolean => Boolean(job.pattern) || job.persistent;

const urgent = (job: Job): boolean => Boolean(job.pattern) || resultKind(job) !== 'success';

const reportUrgent = (pi: ExtensionAPI, state: State, job: Job): void => {
  const successes = job.failed
    ? [...state.jobs.values()].filter(
        other => other.pending && other.group === job.group && !urgent(other),
      )
    : [];

  const cascade = new Set([job]);

  for (const other of state.jobs.values()) {
    if (other.pending && other.skippedBy && cascade.has(other.skippedBy)) {
      cascade.add(other);
    }
  }

  finish(pi, [...successes, ...cascade]);
};

export const tick = (pi: ExtensionAPI, state: State, now = Date.now()): boolean => {
  const running: Job[] = [];
  const due: Job[] = [];

  for (const job of state.jobs.values()) {
    if (isRunning(job)) {
      running.push(job);

      if (job.controller.signal.aborted) {
        continue;
      }

      matches(pi, job);

      if (watched(job) && now - job.lastOutput >= threshold(job.checks)) {
        due.push(job);
      }

      if (job.log.error && !job.warned) {
        job.warned = true;
        send(pi, [row(job, 'warning', 'log incomplete', job.log.error.message)], report(job));
      }
    } else if (job.pending && urgent(job)) {
      reportUrgent(pi, state, job);
    }
  }

  watchdog(pi, due, now);

  const pending = state.jobs.values().filter(job => job.pending);

  for (const [group, jobs] of Map.groupBy(pending, job => job.group)) {
    const others = running.filter(job => job.group === group && !independent(job));

    if (others.length === 0 || jobs.some(job => now - (job.ended ?? now) >= HOLD_MS)) {
      finish(pi, jobs, others);
    }
  }

  return running.length > 0;
};

export const listen = (
  pi: ExtensionAPI,
  state: State,
  redraw: () => void,
): {
  changed: (job?: Job) => void;
  dispose: () => void;
} => {
  let timer: NodeJS.Timeout | undefined;

  const update = (): void => {
    if (tick(pi, state)) {
      timer ??= setInterval(update, BATCH_MS);
    } else {
      clearInterval(timer);
      timer = undefined;
    }

    redraw();
  };

  const changed = (job?: Job): void => {
    if (job && urgent(job)) {
      reportUrgent(pi, state, job);
    }

    timer ??= setInterval(update, BATCH_MS);
    redraw();
  };

  update();

  return {changed, dispose: () => clearInterval(timer)};
};
