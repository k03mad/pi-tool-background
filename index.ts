import {
  type AgentToolResult,
  createBashToolDefinition,
  type ExtensionAPI,
  type ExtensionContext,
  truncateTail,
} from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';

import {executeShell} from './app/bash.ts';
import {
  displayId,
  elapsed,
  endSession,
  findJob,
  isRunning,
  MAX_WAKES,
  restoreNumber,
  startSession,
  type State,
  summary,
} from './app/jobs.ts';
import {tail, TAIL_LINES} from './app/logs.ts';
import {listen} from './app/notifications.ts';
import {createRenderers} from './app/render.ts';
import {installWidget} from './app/widget.ts';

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
  let wrapped = false;

  const restore = (_event: unknown, ctx: ExtensionContext): void => {
    const entries = ctx.sessionManager.getBranch();
    restoreNumber(state, entries);
    render.restore(entries);
  };

  pi.on('session_start', (event, ctx) => {
    state = startSession(ctx.sessionManager.getSessionId());
    restore(event, ctx);
    const bash = pi.getAllTools().find(tool => tool.name === 'bash');

    if (
      !wrapped &&
      bash?.sourceInfo.path === 'builtin:bash' &&
      pi.getActiveTools().includes('bash')
    ) {
      pi.registerTool({
        ...createBashToolDefinition(ctx.cwd),
        execute: (id, args, signal, update, context) =>
          executeShell(state, pi.getSettings(), id, args, signal, update, context, false),
      });

      wrapped = true;
    }

    const widget = ctx.mode === 'tui' ? installWidget(ctx, state) : undefined;
    disposeWidget = widget?.dispose;
    unsubscribe = listen(pi, state, () => widget?.redraw());
  });

  pi.on('session_tree', restore);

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
    description: 'Run a shell command in the background. Returns a job ID and log path.',
    promptSnippet: 'Run commands in the background',
    promptGuidelines: [
      'Use bg_run for commands expected to run over 30s or indefinitely. It notifies you on completion; do not sleep or poll to wait.',
    ],
    executionMode: 'sequential',
    parameters: Type.Object({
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
    }),
    ...render.tool('bg_run'),
    execute(id, args, signal, _update, ctx) {
      const tools = pi.getAllTools();

      const source = (name: string): string | undefined =>
        tools.find(tool => tool.name === name)?.sourceInfo.path;

      if (
        !wrapped ||
        !pi.getActiveTools().includes('bash') ||
        source('bash') !== source('bg_run')
      ) {
        throw new Error(
          'bg_run requires the built-in bash backend; bash is unavailable or overridden by another extension.',
        );
      }

      return executeShell(state, pi.getSettings(), id, args, signal, undefined, ctx, true);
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

        return result(
          (list.truncated ? '[Older jobs omitted]\n' : '') +
            (list.content || 'No background jobs.'),
          {brief: `${jobs.filter(job => isRunning(job)).length} running · ${jobs.length} total`},
        );
      }

      const job = findJob(state, args.id);
      const last = job.error || job.partial?.trim() || job.last;

      return result(`${summary(job)}\n${tail(job, args.lines)}`, {
        brief: [job.status, elapsed(job), last].filter(Boolean).join(' · '),
      });
    },
  });

  pi.registerTool({
    name: 'bg_kill',
    label: 'Background kill',
    description: 'Stop a job and its child processes.',
    promptSnippet: 'Stop background jobs',
    parameters: Type.Object({id: jobId}),
    ...render.tool('bg_kill'),
    async execute(_id, args) {
      const job = findJob(state, args.id);

      if (!isRunning(job)) {
        return result(`${displayId(job.id)} already ${job.status}`);
      }

      job.controller.abort();
      await job.done;

      return result(`${displayId(job.id)} ${job.status}`, {
        brief: job.status === 'stopped' ? 'Stopped' : job.status,
      });
    },
  });
}
