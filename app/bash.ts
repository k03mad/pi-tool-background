import path from 'node:path';

import {
  type AgentToolResult,
  type AgentToolUpdateCallback,
  type BashToolDetails,
  type ExtensionToolContext,
  type ExtensionAPI,
  createBashToolDefinition,
  createLocalBashOperations,
} from '@earendil-works/pi-coding-agent';

import {
  type Args,
  type Child,
  displayId,
  type Job,
  type Running,
  type State,
  track,
} from './jobs.ts';
import {asError, createLog, readRows, tail} from './logs.ts';

type Details = BashToolDetails & {id?: string; log?: string; backgroundId?: string};

export const AUTO_SECONDS = 120;

const compile = (source: string | undefined): RegExp | undefined => {
  if (!source) {
    return;
  }

  return source.startsWith('(?i)') ? new RegExp(source.slice(4), 'i') : new RegExp(source);
};

const foreground = async (
  run: Running,
  child: Child,
  signal: AbortSignal | undefined,
): Promise<Awaited<Running> | null> => {
  const abort = (): void => child.controller.abort();
  signal?.addEventListener('abort', abort, {once: true});
  let timer: NodeJS.Timeout | undefined;
  let moved = false;

  try {
    const deadline = new Promise<void>(resolve => {
      timer = setTimeout(resolve, AUTO_SECONDS * 1000);
    });

    const result = await Promise.race([run, deadline]);

    if (result) {
      return result;
    }

    if (signal?.aborted) {
      return await run;
    }

    try {
      child.last = readRows(child.log.open(), undefined, -1).lines.at(-1) || undefined;
    } catch (err) {
      // A full disk must not terminate a command that's already running.
      child.log.error = asError(err);
    }

    moved = true;
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);

    if (!moved) {
      child.log.close(true);
    }
  }
};

// Both tools go through Pi's spawn context, including its session environment and command prefix.
export const executeShell = async (
  state: State,
  settings: ReturnType<ExtensionAPI['getSettings']>,
  callId: string,
  args: Args,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<BashToolDetails | undefined> | undefined,
  ctx: ExtensionToolContext,
  background: boolean,
): Promise<AgentToolResult<Details | undefined>> => {
  signal?.throwIfAborted();
  const local = createLocalBashOperations(settings);
  const pattern = compile(args.wake_on);
  let job: Job | undefined;

  const tool = createBashToolDefinition(ctx.cwd, {
    ...(settings.shellCommandPrefix && {commandPrefix: settings.shellCommandPrefix}),
    spawnHook(spawn) {
      spawn.env['PYTHONUNBUFFERED'] ??= '1';

      if (background && args.cwd) {
        spawn.cwd = path.resolve(ctx.cwd, args.cwd);
      }

      return spawn;
    },
    operations: {
      async exec(command, cwd, options) {
        if (!background && options.timeout !== undefined && options.timeout <= AUTO_SECONDS) {
          return local.exec(command, cwd, options);
        }

        const controller = new AbortController();
        const log = createLog(state.sessionId);

        if (background) {
          log.open();
        }

        const started = Date.now();

        const child: Child = {
          controller,
          log,
          started,
          lastOutput: started,
          pattern,
          output: options.onData,
        };

        const run = local.exec(command, cwd, {
          ...options,
          signal: controller.signal,
          onData(data) {
            child.lastOutput = Date.now();
            log.append(data);
            child.output?.(data);
          },
        });

        if (!background) {
          const finished = await foreground(run, child, options.signal);

          if (finished) {
            return finished;
          }
        }

        job = track(state, args, child, run);
        // Finish Pi's foreground accumulator. The caller returns the job ID, not this placeholder.
        return {exitCode: 0};
      },
    },
  });

  const result = await tool.execute(callId, args, signal, onUpdate, ctx);

  if (!job) {
    return result;
  }

  const {id, log} = job;

  const text = background
    ? `Started ${displayId(id)}; log: ${log.path}.`
    : `Still running after ${AUTO_SECONDS}s; moved to the background as ${displayId(id)}. Log: ${log.path ?? 'unavailable'}\n${tail(job)}`;

  return {
    content: [{type: 'text', text}],
    details: background
      ? {id, ...(log.path && {log: log.path})}
      : {backgroundId: id, ...(log.path && {fullOutputPath: log.path})},
  };
};
