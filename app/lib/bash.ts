import path from 'node:path';

import {
  type AgentToolResult,
  type BashOperations,
  type ExtensionToolContext,
  type ExtensionAPI,
  createBashToolDefinition,
  createLocalBashOperations,
} from '@earendil-works/pi-coding-agent';

import {type Args, displayId, type Job, jobStatus, type State, track} from './jobs.ts';

export interface RunDetails {
  id: string;
  log: string;
  action: 'Started' | 'Queued' | 'Skipped';
  reason?: string;
}

const requireBash = (pi: ExtensionAPI): void => {
  const tools = pi.getAllTools();
  const source = tools.find(tool => tool.name === 'bash')?.sourceInfo.path;
  const own = tools.find(tool => tool.name === 'bg_run')?.sourceInfo.path;

  if (
    !source ||
    (source !== 'builtin:bash' && source !== own) ||
    !pi.getActiveTools().includes('bash')
  ) {
    throw new Error(
      'bg_run requires the built-in bash backend; bash is unavailable or overridden by another extension.',
    );
  }
};

export const backend =
  (pi: ExtensionAPI): BashOperations['exec'] =>
  (command, cwd, options) => {
    requireBash(pi);
    return createLocalBashOperations(pi.getSettings()).exec(command, cwd, options);
  };

const compile = (source: string | undefined): RegExp | undefined => {
  if (!source) {
    return;
  }

  return source.startsWith('(?i)') ? new RegExp(source.slice(4), 'i') : new RegExp(source);
};

export const executeShell = async (
  state: State,
  pi: ExtensionAPI,
  callId: string,
  args: Args,
  signal: AbortSignal | undefined,
  ctx: ExtensionToolContext,
): Promise<AgentToolResult<RunDetails>> => {
  signal?.throwIfAborted();
  requireBash(pi);
  const settings = pi.getSettings();
  const pattern = compile(args.wake_on);
  let job: Job | undefined;

  // use Pi's session environment and command prefix for bg_run
  const tool = createBashToolDefinition(ctx.cwd, {
    ...(settings.shellCommandPrefix && {commandPrefix: settings.shellCommandPrefix}),
    spawnHook(spawn) {
      spawn.env['PYTHONUNBUFFERED'] ??= '1';

      if (args.cwd) {
        spawn.cwd = path.resolve(ctx.cwd, args.cwd);
      }

      return spawn;
    },
    operations: {
      exec(command, cwd, options) {
        job = track(state, args, pattern, {command, cwd, env: options.env});

        return Promise.resolve({exitCode: 0});
      },
    },
  });

  await tool.execute(callId, {command: args.command}, signal, undefined, ctx);

  if (!job) {
    throw new Error('Background job did not start');
  }

  const {id, log} = job;

  if (job.skippedBy) {
    const reason = jobStatus(job);

    return {
      content: [{type: 'text', text: `${displayId(id)} ${reason}.`}],
      details: {id, log: log.path, action: 'Skipped', reason},
    };
  }

  const action = job.status === 'waiting' ? 'Queued' : 'Started';
  const reason = job.status === 'waiting' ? jobStatus(job) : '';
  const text = `${action} ${displayId(id)}${reason ? ` (${reason})` : ''}; log: ${log.path}.`;

  return {
    content: [{type: 'text', text}],
    details: {id, log: log.path, action, ...(reason && {reason})},
  };
};
