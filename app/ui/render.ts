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

import type {RunDetails} from '../lib/bash.ts';
import {jobName} from '../lib/jobs.ts';
import {clean} from '../lib/logs.ts';
import type {Row} from '../lib/notifications.ts';

import {detail, jobId, title} from './style.ts';

type Context = Parameters<NonNullable<ToolRenderers['renderCall']>>[2];
interface Label {
  id?: string | undefined;
  name?: string | undefined;
  status?: string | undefined;
}
interface Report {
  rows: Row[];
}
interface Call {
  id: string;
  group: Call[];
  name?: string;
  failed?: boolean;
  job?: string | undefined;
  action?: string | undefined;
  redraw?: () => void;
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map(part => part.text).join('\n') : String(content ?? '');

const plain = (text: string): string =>
  text
    .split(/\r\n|[\r\n]/)
    .map(line => clean(line))
    .join('\n');

const runDetails = (value: unknown): RunDetails | undefined => {
  const run = value as RunDetails | undefined;
  return run?.id && ['Started', 'Queued', 'Skipped'].includes(run.action) ? run : undefined;
};

const statusText = (value: string): string => {
  const status = clean(value).replace(/^#\d+ already /u, 'already ');

  if (/^(?:already )?(?:waiting for |skipped: )/u.test(status)) {
    return status.replace('skipped: ', 'skipped · ').replaceAll(/#\d+/gu, jobId);
  }

  return status === 'Stopped' ? 'stopped' : status;
};

const output = (theme: Theme, value: string): string => theme.fg('toolOutput', plain(value));

const card = (theme: Theme, pad: number, color: ThemeBg): Box =>
  new Box(pad, 1, line => theme.bg(color, line));

const neutral = (item: Row): boolean =>
  ['warning', 'match', 'stopped', 'skipped'].includes(item.kind);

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
  const ids = jobs.map(item => (item.id ? jobId(item.id) : ''));
  const idWidth = Math.max(4, ...ids.map(id => id.length));

  const labels = jobs.map(
    (item, i) => `${(ids[i] ?? '').padEnd(idWidth)} ${clean(item.name ?? '') || '…'}`,
  );

  const longest = Math.max(...labels.map(label => visibleWidth(label)));
  const column = Math.max(...jobs.map(item => visibleWidth(item.status ?? '')));

  return {
    invalidate(): void {
      // Each render applies the current theme to unstyled labels.
    },
    render(width): string[] {
      const limit = Math.min(longest, Math.max(1, column ? width - column - 3 : width));

      return labels.flatMap((label, i) => {
        const status = jobs[i]?.status;
        const suffix = status ? detail(theme, status) : '';

        if (status && visibleWidth(label) > limit) {
          return wrapTextWithAnsi(title(theme, label) + suffix, Math.max(1, width));
        }

        const name = stripTerminalSequences(truncateToWidth(label, limit, '…', true));
        return truncateToWidth(title(theme, name) + suffix, width);
      });
    },
  };
};

const groupCard = (
  theme: Theme,
  pad: number,
  jobs: Label[],
  action: 'starting' | 'started' | 'completed' | '',
): Box => {
  const box = card(theme, pad, action === 'starting' ? 'toolPendingBg' : 'toolSuccessBg');

  box.addChild(
    new Text(title(theme, 'BG') + detail(theme, `${jobs.length} jobs ${action}`.trimEnd()), 0, 0),
  );

  box.addChild(new Spacer(1));
  box.addChild(jobList(theme, jobs));
  return box;
};

const reportCard = (theme: Theme, pad: number, item: Row): Box => {
  const [status = '', time] = item.status.split(' · ');
  const error = item.kind === 'error';
  const box = card(theme, pad, background(error, neutral(item)));
  const color = item.kind === 'error' || item.kind === 'warning' ? item.kind : 'muted';
  const label = item.kind === 'success' ? 'done' : statusText(status);

  const header =
    title(theme, `${jobId(item.id)} ${clean(item.name)}`) +
    detail(theme, label, color) +
    (time ? detail(theme, clean(time)) : '');

  box.addChild(new Text(header, 0, 0));

  if (item.last && item.last !== '(no output)') {
    box.addChild(new Text(`\n${output(theme, item.last)}`, 0, 0));
  }

  return box;
};

const renderMessage: MessageRenderer<Report> = (message, {expanded, outputPad}, theme) => {
  const rows = message.details?.rows ?? [];

  if (expanded) {
    const bg = background(
      rows.some(item => item.kind === 'error'),
      rows.some(item => neutral(item)),
    );

    const box = card(theme, outputPad, bg);

    box.addChild(
      new Text(`${title(theme, 'BG')}\n\n${output(theme, textOf(message.content))}`, 0, 0),
    );

    return box;
  }

  const successes = rows.filter(item => item.kind === 'success');
  const body = new Container();

  if (successes.length > 1) {
    const jobs = successes.map(item => ({...item, status: item.status.split(' · ')[1]}));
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

    const details = runDetails(result.details);
    const job = details?.id;
    const failed = isError || !job;

    if (item.job === job && item.failed === failed) {
      return;
    }

    item.job = job;

    item.action =
      details?.action === 'Skipped' && details.reason ? details.reason : details?.action;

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

            const mixed = runs.some(item => item.action && item.action !== 'Started');

            const jobs = runs.map(item => ({
              id: item.job,
              name: item.name,
              status: mixed && item.action ? statusText(item.action.toLowerCase()) : undefined,
            }));

            const finished = mixed ? '' : 'started';
            const action = jobs.every(job => job.id) ? finished : 'starting';

            return groupCard(theme, context.outputPad, jobs, action);
          }

          let header =
            name === 'bg_run'
              ? title(theme, `$ ${plain(String(args?.command ?? '').trim()) || '...'}`)
              : title(theme, args?.id ? jobId(args.id) : 'BG') + detail(theme, name.slice(3));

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

          const run = name === 'bg_run' ? runDetails(result.details) : undefined;
          let body: string;

          if (expanded || context.isError) {
            body = output(theme, text);
          } else if (run) {
            const status = run.reason ?? run.action.toLowerCase();
            body = title(theme, jobId(run.id)) + detail(theme, statusText(status));
          } else {
            const details: {brief?: string} | undefined = result.details;
            const brief = details?.brief ?? text.split('\n')[0] ?? '';
            const [status = '', ...rest] = brief.split(' · ');
            body = output(theme, [statusText(status), ...rest].join(' · '));
          }

          return name === 'bg_run' ? runPart(theme, context, body) : new Text(`\n${body}`, 0, 0);
        },
      };
    },
  };
};
