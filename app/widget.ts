import type {ExtensionContext, Theme} from '@earendil-works/pi-coding-agent';
import {type Component, truncateToWidth} from '@earendil-works/pi-tui';

import {displayId, elapsed, isRunning, type Job, type State} from './jobs.ts';
import {asError, clean, readRows} from './logs.ts';
import {silence} from './notifications.ts';

const MAX_VISIBLE = 3;
const LOG_ROW = Symbol('log');

interface LogView {
  job: Job;
  scroll: (delta: number) => void;
  lines: (rows: number, theme: Theme) => string[];
}

const logView = (job: Job): LogView => {
  let top: number | undefined;
  let page: ReturnType<typeof readRows> | undefined;
  let height = 0;
  let version: number | undefined;
  let error: string | undefined;

  const refresh = (): void => {
    version = job.lastOutput;

    try {
      error = undefined;

      if (top !== undefined) {
        page = readRows(job.log.path, top, height);

        if (page.end < page.size) {
          return;
        }

        top = undefined;
      }

      page = readRows(job.log.path, undefined, -height);
    } catch (err) {
      page = undefined;
      error = clean(asError(err).message);
    }
  };

  return {
    job,
    scroll(delta: number): void {
      if (!page || (delta > 0 && top === undefined)) {
        return;
      }

      try {
        const offset = readRows(job.log.path, page.start, delta);
        top = delta < 0 ? offset.start : offset.end;
        refresh();
      } catch (err) {
        page = undefined;
        error = clean(asError(err).message);
      }
    },
    lines(rows: number, theme: Theme): string[] {
      if (height !== rows || (top === undefined && version !== job.lastOutput)) {
        height = rows;
        refresh();
      }

      if (error) {
        return [theme.fg('error', error)];
      }

      if (!page?.lines.length) {
        return [theme.fg('dim', 'no output yet')];
      }

      return page.lines.map(line => theme.fg('toolOutput', line));
    },
  };
};

export const installWidget = (
  ctx: ExtensionContext,
  state: State,
): {redraw: () => void; dispose: () => void} => {
  let redraw: (() => void) | undefined;

  ctx.ui.setWidget('background-jobs', (tui, theme): Component => {
    let expanded = false;
    let view: LogView | undefined;
    let targets: (Job | typeof LOG_ROW | null)[] = [];
    redraw = (): void => tui.requestRender();

    return {
      invalidate() {
        targets = [];
      },
      handleMouse(event) {
        const target = targets[event.y];

        if (target === LOG_ROW) {
          if (!view || event.type !== 'wheel' || !event.wheelDelta) {
            return;
          }

          view.scroll(event.wheelDelta);
        } else {
          if (event.type !== 'click' || event.button !== 'left' || target === undefined) {
            return;
          }

          if (target === null) {
            expanded = !expanded;
            view = undefined;
          } else if (isRunning(target)) {
            view = view?.job === target ? undefined : logView(target);
          }
        }

        tui.requestRender();
        return {handled: true};
      },
      render(width) {
        const jobs = [...state.jobs.values()].filter(job => isRunning(job));

        if (view && !isRunning(view.job)) {
          view = undefined;
        }

        const now = Date.now();
        const lines: string[] = [];
        targets = [];

        if (jobs.length > MAX_VISIBLE) {
          if (view) {
            expanded = true;
          }

          const quiet = jobs.filter(job => silence(job, now)).length;
          const warning = quiet ? theme.fg('warning', ` · ${quiet} silent`) : '';

          lines.push(
            theme.fg('accent', expanded ? '▾ ' : '▸ ') +
              theme.fg('toolTitle', `${jobs.length} jobs`) +
              warning,
          );

          targets.push(null);

          if (!expanded) {
            return [truncateToWidth(lines[0] ?? '', width)];
          }
        } else {
          expanded = false;
        }

        const height = Math.max(1, Math.floor(tui.terminal.rows / 2) - jobs.length - lines.length);
        const indent = expanded ? '  ' : '';

        for (const job of jobs) {
          const open = view?.job === job;
          const quiet = silence(job, now);
          const warning = job.log.error ? 'log incomplete' : quiet && `no output for ${quiet}`;
          const text = warning || (!open && (job.partial?.trim() || job.last));

          lines.push(
            indent +
              theme.fg('accent', open ? '▾ ' : '▸ ') +
              theme.fg('toolTitle', `${displayId(job.id)} ${job.name}`) +
              theme.fg('dim', ` · ${elapsed(job)}`) +
              (text ? theme.fg(warning ? 'warning' : 'dim', ` · ${text}`) : ''),
          );

          targets.push(job);

          if (open && view) {
            for (const line of view.lines(height, theme)) {
              lines.push(`${indent}  ${line}`);
              targets.push(LOG_ROW);
            }
          }
        }

        return lines.map(line => truncateToWidth(line, width));
      },
    };
  });

  return {
    redraw: (): void => redraw?.(),
    dispose(): void {
      redraw = undefined;
      ctx.ui.setWidget('background-jobs', undefined);
    },
  };
};
