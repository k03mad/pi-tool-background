import {
  type AgentToolResult,
  type ExtensionAPI,
  truncateTail,
} from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';

import {backend, executeShell} from './lib/bash.ts';
import {installHandoff} from './lib/handoff.ts';
import {
  advance,
  displayId,
  elapsed,
  endSession,
  findJob,
  isActive,
  isRunning,
  jobStatus,
  restoreNumber,
  runParams,
  startSession,
  type State,
  stopJob,
  summary,
} from './lib/jobs.ts';
import {tail, TAIL_LINES} from './lib/logs.ts';
import {listen} from './lib/notifications.ts';
import {createRenderers} from './ui/render.ts';
import {installWidget} from './ui/widget.ts';

const jobId = Type.String({description: 'Job ID, e.g. #1'});

const result = (
  text: string,
  details: {brief?: string} = {},
): Promise<AgentToolResult<{brief?: string}>> =>
  Promise.resolve({
    content: [{type: 'text' as const, text}],
    details,
  });

export default function toolBackground(pi: ExtensionAPI): void {
  const render = createRenderers(pi);
  let state: State;
  let unsubscribe: () => void;
  let disposeWidget: (() => void) | undefined;

  pi.on('session_start', (_, ctx) => {
    state = startSession(ctx.sessionManager.getSessionId());
    restoreNumber(state, ctx.sessionManager.getEntries());
    render.restore(ctx.sessionManager.getBranch());
    const widget = ctx.mode === 'tui' ? installWidget(ctx, state) : undefined;
    disposeWidget = widget?.dispose;
    const exec = backend(pi);
    advance(state, exec);
    const notifications = listen(pi, state, () => widget?.redraw());
    unsubscribe = notifications.dispose;

    state.changed = (job): void => {
      advance(state, exec);
      notifications.changed(job);
    };
  });

  installHandoff(pi, () => state);

  pi.on('session_tree', (_, ctx) => {
    render.restore(ctx.sessionManager.getBranch());
  });

  pi.on('agent_start', () => {
    state.group++;
  });

  pi.on('session_shutdown', event => {
    if (!state) {
      return;
    }

    unsubscribe();
    disposeWidget?.();
    endSession(state, event.reason === 'reload');
    disposeWidget = undefined;
  });

  pi.registerTool({
    name: 'bg_run',
    label: 'Background',
    description:
      'Run a shell command in the background now or after other jobs. Returns a job ID and log path.',
    promptSnippet: 'Run commands in the background',
    promptGuidelines: [
      'Use bg_run for polling, waiting, and commands expected to run over 30s or indefinitely.',
      'Background jobs notify you automatically on completion. Continue independent work or end your turn immediately. Never wait within a response, sleep, or poll for job status.',
    ],
    executionMode: 'sequential',
    parameters: runParams,
    ...render.tool('bg_run'),
    execute(id, args, signal, _update, ctx) {
      return executeShell(state, pi, id, args, signal, ctx);
    },
  });

  pi.registerTool({
    name: 'bg_status',
    label: 'Background status',
    description: 'List jobs or show one job and its log tail (max 2000 lines / 50 KB).',
    promptSnippet: 'Check background jobs and logs',
    parameters: Type.Object({
      id: Type.Optional(jobId),
      lines: Type.Optional(
        Type.Integer({minimum: 1, description: `Tail length, default ${TAIL_LINES}`}),
      ),
    }),
    ...render.tool('bg_status'),
    execute(_id, args) {
      if (!args.id) {
        const jobs = [...state.jobs.values()];
        const list = truncateTail(jobs.map(job => summary(job)).join('\n\n'));
        const waiting = jobs.filter(job => job.status === 'waiting').length;

        const counts = [
          `${jobs.filter(job => isRunning(job)).length} running`,
          waiting && `${waiting} waiting`,
          `${jobs.length} total`,
        ];

        return result(
          (list.truncated ? '[Older jobs omitted]\n' : '') +
            (list.content || 'No background jobs.'),
          {brief: counts.filter(Boolean).join(' · ')},
        );
      }

      const job = findJob(state, args.id);
      const last = job.error || job.partial?.trim() || job.last;
      const log = job.started === undefined ? '' : `\n${tail(job, args.lines)}`;

      return result(summary(job) + log, {
        brief: [jobStatus(job), elapsed(job), last].filter(Boolean).join(' · '),
      });
    },
  });

  pi.registerTool({
    name: 'bg_kill',
    label: 'Background kill',
    description: 'Stop a running or queued job, its child processes and dependent jobs.',
    promptSnippet: 'Stop background jobs',
    parameters: Type.Object({id: jobId}),
    ...render.tool('bg_kill'),
    async execute(_id, args) {
      const job = findJob(state, args.id);

      if (!isActive(job)) {
        return result(`${displayId(job.id)} already ${jobStatus(job)}`);
      }

      stopJob(state, job);
      await job.done;

      const status = jobStatus(job);

      return result(`${displayId(job.id)} ${status}`, {
        brief: status === 'stopped' ? 'Stopped' : status,
      });
    },
  });
}
