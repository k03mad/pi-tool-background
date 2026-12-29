import {readFileSync} from 'node:fs';
import path from 'node:path';

import {
  createBashToolDefinition,
  createLocalBashOperations,
  getAgentDir,
  type BashToolDetails,
  type ExtensionAPI,
} from '@earendil-works/pi-coding-agent';
import type {KeyId} from '@earendil-works/pi-tui';
import {Type} from 'typebox';
import {Value} from 'typebox/value';

import {adopt, capture, displayId, type Job, type State} from './jobs.ts';
import {asError} from './logs.ts';

const configSchema = Type.Object({
  backgroundShortcutEnabled: Type.Optional(Type.Boolean()),
  backgroundShortcut: Type.Optional(Type.String({pattern: String.raw`^ctrl\+[a-z]$`})),
});

const readShortcut = (pi: ExtensionAPI): KeyId | undefined => {
  const file = path.join(getAgentDir(), 'pi-tool-background.json');
  let key: KeyId | undefined;

  try {
    // oxlint-disable-next-line node/no-sync -- Register shortcuts during extension loading.
    const config: unknown = JSON.parse(readFileSync(file, 'utf8'));

    if (!Value.Check(configSchema, config)) {
      throw new Error(
        'Expected a boolean backgroundShortcutEnabled and a backgroundShortcut such as "ctrl+b".',
      );
    }

    if (config.backgroundShortcutEnabled) {
      key = (config.backgroundShortcut ?? 'ctrl+b') as KeyId;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }

    const reason = err instanceof SyntaxError ? 'Invalid JSON' : asError(err).message;

    pi.on('session_start', (_, ctx) => {
      ctx.ui.notify(`Cannot load ${file}: ${reason}`, 'warning');
    });
  }

  return key;
};

export const installHandoff = (pi: ExtensionAPI, current: () => State): void => {
  const key = readShortcut(pi);

  if (!key) {
    return;
  }

  const pending = new Set<() => void>();

  pi.registerShortcut(key, {
    description: 'Move the running bash command to the background',
    handler(ctx) {
      const [move] = pending;

      if (pending.size !== 1 || !move) {
        ctx.ui.notify('Expected one running foreground bash command.', 'warning');
        return;
      }

      try {
        move();
      } catch (err) {
        ctx.ui.notify(`Cannot background bash: ${asError(err).message}`, 'error');
      }
    },
  });

  pi.on('session_start', (_, ctx) => {
    if (ctx.mode !== 'tui' || !pi.getActiveTools().includes('bash')) {
      return;
    }

    const bash = pi.getAllTools().find(tool => tool.name === 'bash');

    // Pi also labels SDK baseToolsOverride entries builtin:bash, but synthesizes
    // those definitions without the built-in tool’s prompt metadata.
    if (bash?.sourceInfo.path !== 'builtin:bash' || !bash.promptGuidelines?.length) {
      return;
    }

    pi.registerTool({
      ...createBashToolDefinition(ctx.cwd),
      async execute(id, args, signal, update, context) {
        const state = current();
        const settings = pi.getSettings();
        const local = createLocalBashOperations(settings);
        let job: Job | undefined;

        const tool = createBashToolDefinition(context.cwd, {
          ...(settings.shellCommandPrefix && {commandPrefix: settings.shellCommandPrefix}),
          operations: {
            async exec(command, cwd, options) {
              // Nested calls (e.g. codemode) need the actual structured shell result.
              if (id.includes('/') || signal?.aborted) {
                return local.exec(command, cwd, options);
              }

              const controller = new AbortController();
              const cancel = (): void => controller.abort(signal?.reason);
              signal?.addEventListener('abort', cancel, {once: true});
              let output = options.onData;
              const started = Date.now();

              const running = local.exec(command, cwd, {
                ...options,
                signal: controller.signal,
                onData: data => output(data),
              });

              const moved = Promise.withResolvers<never>();

              const move = (): void => {
                if (!state.changed || controller.signal.aborted) {
                  return;
                }

                job = adopt(state, args.command, started, controller, running);
                output = capture(job);
                pending.delete(move);
                signal?.removeEventListener('abort', cancel);
                // Let Pi flush and close its foreground output without inventing an exit code.
                moved.reject(new Error('Moved to background'));
              };

              pending.add(move);

              try {
                return await Promise.race([running, moved.promise]);
              } finally {
                pending.delete(move);
                signal?.removeEventListener('abort', cancel);
              }
            },
          },
        });

        try {
          return await tool.execute(id, args, signal, update, context);
        } catch (err) {
          if (!job) {
            throw err;
          }

          const text = `Moved to background ${displayId(job.id)}; log: ${job.log.path}. Earlier output is not in the log.`;

          const details: BashToolDetails & {id: string; log: string} = {
            id: job.id,
            log: job.log.path,
          };

          return {content: [{type: 'text', text}], details};
        }
      },
    });
  });
};
