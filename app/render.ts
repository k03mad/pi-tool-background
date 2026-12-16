import type {
  ExtensionAPI,
  MessageEndEvent,
  MessageRenderer,
  SessionEntry,
  Theme,
  ThemeBg,
  ToolRenderers,
} from '@earendil-works/pi-coding-agent';
import {
  Box,
  type Component,
  Container,
  Spacer,
  stripTerminalSequences,
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui';

import {displayId, jobName} from './jobs.ts';
import {clean} from './logs.ts';
import type {Row} from './notifications.ts';

type Context = Parameters<NonNullable<ToolRenderers['renderCall']>>[2];
interface Label {
  id?: string | undefined;
  name?: string | undefined;
  time?: string | undefined;
}
interface Legacy {
  error?: boolean;
  headline?: string;
  last?: string;
}
interface Report extends Legacy {
  earlier?: Legacy[];
  rows?: Row[];
}
interface Call {
  id: string;
  group: Call[];
  name?: string;
  failed?: boolean;
  job?: string | undefined;
  redraw?: () => void;
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map(part => part.text).join('\n') : String(content ?? '');

const oldIds = (text: string): string => text.replaceAll(/\bbg(\d+)\b/g, '#$1');

const plain = (text: string): string =>
  text
    .split(/\r\n|[\r\n]/)
    .map(line => clean(line))
    .join('\n');

const title = (theme: Theme, value: string): string => theme.fg('toolTitle', theme.bold(value));
const output = (theme: Theme, value: string): string => theme.fg('toolOutput', plain(value));

const card = (theme: Theme, pad: number, color: ThemeBg): Box =>
  new Box(pad, 1, line => theme.bg(color, line));

const neutral = (item: Row): boolean => ['warning', 'match', 'stopped'].includes(item.kind);

const background = (error: boolean, pending: boolean): ThemeBg => {
  if (error) {
    return 'toolErrorBg';
  }

  return pending ? 'toolPendingBg' : 'toolSuccessBg';
};

const runPart = (theme: Theme, context: Context, text: string): Text => {
  const bg = background(context.isError, context.isPartial);

  return new Text(`${text}\n`, context.outputPad, 0, line => theme.bg(bg, line));
};

const jobList = (theme: Theme, jobs: Label[]): Component => {
  const ids = jobs.map(item => (item.id ? displayId(item.id) : ''));
  const idWidth = Math.max(2, ...ids.map(id => id.length));

  const labels = jobs.map(
    (item, i) => `${(ids[i] ?? '').padEnd(idWidth)} ${clean(item.name ?? '') || '…'}`,
  );

  const longest = Math.max(...labels.map(label => visibleWidth(label)));
  const column = Math.max(...jobs.map(item => visibleWidth(item.time ?? '')));

  return {
    invalidate(): void {
      // Each render applies the current theme to unstyled labels.
    },
    render(width): string[] {
      const limit = Math.min(longest, Math.max(1, width - column - 2));

      return labels.flatMap((label, i) => {
        const duration = jobs[i]?.time;
        const time = duration ? theme.fg('muted', `  ${duration}`) : '';

        if (duration && visibleWidth(label) > limit) {
          return wrapTextWithAnsi(theme.fg('toolOutput', label) + time, Math.max(1, width));
        }

        const name = stripTerminalSequences(truncateToWidth(label, limit, '…', true));
        return truncateToWidth(theme.fg('toolOutput', name) + time, width);
      });
    },
  };
};

const groupCard = (
  theme: Theme,
  pad: number,
  jobs: Label[],
  action: 'starting' | 'started' | 'completed',
): Box => {
  const box = card(theme, pad, action === 'starting' ? 'toolPendingBg' : 'toolSuccessBg');

  box.addChild(
    new Text(
      `${title(theme, 'background')} ${theme.fg('muted', `${jobs.length} jobs ${action}`)}`,
      0,
      0,
    ),
  );

  box.addChild(new Spacer(1));
  box.addChild(jobList(theme, jobs));
  return box;
};

const legacyRows = (details: Report): Row[] =>
  [...(details.earlier ?? []), details].map(item => ({
    kind: item.error ? 'error' : 'legacy',
    status: oldIds(item.headline ?? ''),
    last: item.last,
  }));

const reportCard = (theme: Theme, pad: number, item: Row): Box => {
  const [status = '', time] = item.status.split(' · ');
  const error = item.kind === 'error';
  const active = neutral(item);
  const box = card(theme, pad, background(error, active));
  const name = item.id ? `${item.id} ${item.name}` : status;
  let header = title(theme, `background ${clean(name)}`);

  if (time) {
    header += theme.fg('muted', ` (${clean(time)})`);
  }

  if (item.id && active) {
    header += theme.fg(item.kind === 'warning' ? 'warning' : 'muted', ` ${clean(status)}`);
  }

  box.addChild(new Text(header, 0, 0));

  if (item.last && item.last !== '(no output)') {
    box.addChild(new Text(`\n${output(theme, item.last)}`, 0, 0));
  }

  if (error && item.id) {
    const reason = status.replace(/^exit (\d+)$/, 'Command exited with code $1');
    box.addChild(new Text(`\n${output(theme, reason)}`, 0, 0));
  }

  return box;
};

const renderMessage: MessageRenderer<Report> = (message, {expanded, outputPad}, theme) => {
  const details = message.details ?? {};
  const rows = details.rows ?? legacyRows(details);

  if (expanded) {
    const bg = background(
      rows.some(item => item.kind === 'error'),
      rows.some(item => neutral(item)),
    );

    const box = card(theme, outputPad, bg);

    box.addChild(
      new Text(`${title(theme, 'background')}\n\n${output(theme, textOf(message.content))}`, 0, 0),
    );

    return box;
  }

  const successes = rows.filter(item => item.kind === 'success');
  const body = new Container();

  if (successes.length > 1) {
    const jobs = successes.map(item => ({...item, time: item.status.split(' · ')[1]}));
    body.addChild(groupCard(theme, outputPad, jobs, 'completed'));
  }

  for (const item of rows) {
    if (successes.length > 1 && item.kind === 'success') {
      continue;
    }

    if (body.children.length > 0) {
      body.addChild(new Spacer(1));
    }

    body.addChild(reportCard(theme, outputPad, item));
  }

  return body;
};

type ToolName = 'bg_run' | 'bg_status' | 'bg_kill';
interface Renderers {
  restore: (entries: SessionEntry[]) => void;
  tool: (name: ToolName) => ToolRenderers;
}

export const createRenderers = (pi: ExtensionAPI): Renderers => {
  pi.registerMessageRenderer('background-job', renderMessage);
  const calls = new Map<string, Call>();
  let group: Call[] = [];

  const refresh = (items: Call[]): void => {
    for (const item of items) {
      item.redraw?.();
    }
  };

  const finish = (id: string, result: {details?: unknown}, isError: boolean): void => {
    const item = calls.get(id);

    if (!item) {
      return;
    }

    const job = (result?.details as {id?: string} | undefined)?.id;
    const failed = isError || !job;

    if (item.job === job && item.failed === failed) {
      return;
    }

    item.job = job;
    item.failed = failed;
    refresh(item.group);
  };

  const record = (msg: MessageEndEvent['message']): void => {
    if (msg.role === 'toolResult') {
      return finish(msg.toolCallId, msg, msg.isError);
    }

    if (msg.role !== 'assistant') {
      group = [];
      return;
    }

    const interrupted = msg.stopReason === 'aborted' || msg.stopReason === 'error';

    for (const part of msg.content) {
      if (part.type === 'text' && part.text.trim()) {
        group = [];
      }

      if (part.type !== 'toolCall') {
        continue;
      }

      if (part.name !== 'bg_run') {
        group = [];
        continue;
      }

      // Each streaming update repeats the entire message, including earlier calls.
      let item = calls.get(part.id);

      if (!item) {
        item = {id: part.id, group};
        calls.set(item.id, item);
        group.push(item);
      }

      ({group} = item);
      const name = jobName(part.arguments ?? {});

      if (item.name === name && !interrupted) {
        continue;
      }

      item.name = name;

      if (interrupted) {
        item.failed = true;
      }

      refresh(group);
    }

    if (interrupted) {
      group = [];
    }
  };

  pi.on('message_update', event => record(event.message));

  pi.on('tool_execution_end', event => {
    if (event.toolName === 'bg_run') {
      finish(event.toolCallId, event.result, event.isError);
    }
  });

  pi.on('message_end', event => record(event.message));

  const combined = (context: Context): Call[] | undefined => {
    if (context.expanded || context.isError) {
      return;
    }

    const item = calls.get(context.toolCallId);

    if (!item || item.failed) {
      return;
    }

    item.redraw = context.invalidate;
    const runs = item.group.filter(call => !call.failed);
    return runs.length > 1 ? runs : undefined;
  };

  return {
    restore(entries: SessionEntry[]): void {
      calls.clear();
      group = [];

      for (const entry of entries) {
        if (entry.type === 'message') {
          record(entry.message);
        }

        if (entry.type === 'custom_message') {
          group = [];
        }
      }

      for (const item of calls.values()) {
        if (!item.job) {
          item.failed = true;
        }
      }
    },
    tool(name: ToolName): ToolRenderers {
      return {
        // Pi's default shell leaves a spacer even when both slots of a grouped call are empty.
        renderShell: name === 'bg_run' ? 'self' : 'default',
        renderCall(input, theme, context): Component {
          const args = input as {command?: string; id?: string};
          const runs = combined(context);

          if (runs) {
            if (runs[0]?.id !== context.toolCallId) {
              return new Container();
            }

            const jobs = runs.map(item => ({id: item.job, name: item.name}));

            return groupCard(
              theme,
              context.outputPad,
              jobs,
              jobs.every(job => job.id) ? 'started' : 'starting',
            );
          }

          let header =
            name === 'bg_run'
              ? title(theme, `$ ${plain(String(args?.command ?? '').trim()) || '...'}`)
              : title(theme, `background ${name.slice(3)}`) +
                theme.fg('accent', ` ${args?.id ? clean(displayId(args.id)) : '(all)'}`);

          if (context.expanded) {
            for (const [key, value] of Object.entries(args ?? {})) {
              if (key !== 'command' && key !== 'id') {
                header += theme.fg('muted', `\n${clean(key)}: ${clean(value)}`);
              }
            }
          }

          return name === 'bg_run'
            ? runPart(theme, context, `\n${header}`)
            : new Text(header, 0, 0);
        },
        renderResult(result, {expanded}, theme, context): Component {
          if (combined(context)) {
            return new Container();
          }

          const text = textOf(result.content);
          const details: {id?: string; brief?: string} | undefined = result.details;
          const id = details?.id;

          const brief =
            name === 'bg_run' && id
              ? `Started background job ${displayId(id)}`
              : (details?.brief ?? oldIds(text.split('\n')[0] ?? ''));

          const body = output(theme, expanded || context.isError ? text : brief);
          return name === 'bg_run' ? runPart(theme, context, body) : new Text(`\n${body}`, 0, 0);
        },
      };
    },
  };
};
