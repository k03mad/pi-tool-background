import path from 'node:path';

import {
  type AgentToolResult,
  type ExtensionToolContext,
  type ExtensionAPI,
  createBashToolDefinition,
  createLocalBashOperations,
} from '@earendil-works/pi-coding-agent';

import {type Args, displayId, type Job, type State, track} from './jobs.ts';

const compile = (source: string | undefined): RegExp | undefined => {
  if (!source) {
    return;
  }

  return source.startsWith('(?i)') ? new RegExp(source.slice(4), 'i') : new RegExp(source);
};

export const executeShell = async (
  state: State,
  settings: ReturnType<ExtensionAPI['getSettings']>,
  callId: string,
  args: Args,
  signal: AbortSignal | undefined,
  ctx: ExtensionToolContext,
): Promise<AgentToolResult<{id: string; log: string}>> => {
  signal?.throwIfAborted();
  const local = createLocalBashOperations(settings);
  const pattern = compile(args.wake_on);
  let job: Job | undefined;

  // use Pi's session environment and command prefix without registering a bash override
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
        job = track(state, args, pattern, (jobSignal, onData) =>
          local.exec(command, cwd, {...options, signal: jobSignal, onData}),
        );

        return Promise.resolve({exitCode: 0});
      },
    },
  });

  await tool.execute(callId, {command: args.command}, signal, undefined, ctx);

  if (!job) {
    throw new Error('Background job did not start');
  }

  const {id, log} = job;

  return {
    content: [{type: 'text', text: `Started ${displayId(id)}; log: ${log.path}.`}],
    details: {id, log: log.path},
  };
};
