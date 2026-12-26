import type {ExtensionContext, Theme} from '@earendil-works/pi-coding-agent';
import {
  type Component,
  sliceByColumn,
  type TuiMouseEventResult,
  visibleWidth,
} from '@earendil-works/pi-tui';

import {
  elapsed,
  isActive,
  isRunning,
  type Job,
  jobStatus,
  type State,
  stopJob,
  USER_STOP,
} from '../lib/jobs.ts';
import {asError, clean, readRows} from '../lib/logs.ts';
import {silence} from '../lib/notifications.ts';

import {detail, ID_PREFIX, jobId, title} from './style.ts';

const MAX_VISIBLE = 3;
const LOG_ROW = Symbol('log');
const STOP = '[stop]';
const STOP_WIDTH = visibleWidth(STOP);

type Target = {job: Job; stopX: number | undefined} | typeof LOG_ROW | null;

const fitLine = (line: string, width: number, pad = false): string => {
  if (width <= 0) {
    return '';
  }

  // truncateToWidth resets the color before the ellipsis
  const text =
    visibleWidth(line) > width ? `${sliceByColumn(line, 0, width - 1, true)}…\u001B[0m` : line;

  return pad ? text + ' '.repeat(width - visibleWidth(text)) : text;
};

const fitName = (name: string, width: number): string => {
  if (visibleWidth(name) <= width) {
    return name;
  }

  const prefix = sliceByColumn(name, 0, Math.max(0, width - 1), true);
  const boundary = name[prefix.length] === ' ' ? prefix.length : prefix.lastIndexOf(' ');
  const short = boundary > 0 ? prefix.slice(0, boundary) : prefix;
  return `${short.trimEnd().replace(/[,;:]$/u, '')}…`;
};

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

  const refresh = (delta?: number): void => {
    try {
      if (delta !== undefined) {
        if (!page || (delta > 0 && top === undefined)) {
          return;
        }

        const offset = readRows(job.log.path, page.start, delta);
        top = delta < 0 ? offset.start : offset.end;
      }

      version = job.lastOutput;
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
    scroll: refresh,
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
    let targets: Target[] = [];
    redraw = (): void => tui.requestRender();

    return {
      invalidate(): void {
        targets = [];
      },
      handleMouse(event): TuiMouseEventResult | undefined {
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
          } else if (isActive(target.job)) {
            const {job, stopX} = target;

            if (
              stopX !== undefined &&
              event.x >= stopX &&
              event.x < stopX + STOP_WIDTH &&
              (event.clickCount ?? 1) === 1
            ) {
              stopJob(state, job, USER_STOP);
            } else {
              view = view?.job === job ? undefined : logView(job);
            }
          }
        }

        tui.requestRender();
        return {handled: true};
      },
      render(width): string[] {
        const jobs = [...state.jobs.values()].filter(job => isActive(job));

        if (view && !isActive(view.job)) {
          view = undefined;
        }

        const now = Date.now();
        const lines: string[] = [];
        targets = [];

        if (jobs.length > MAX_VISIBLE) {
          if (view) {
            expanded = true;
          }

          const running = jobs.filter(job => isRunning(job)).length;
          const waiting = jobs.length - running;
          const counts = waiting ? ` · ${running} running · ${waiting} waiting` : '';
          const quiet = jobs.filter(job => silence(job, now)).length;
          const warning = quiet ? detail(theme, `${quiet} silent`, 'warning') : '';

          const header =
            theme.fg('accent', expanded ? '▼ ' : '▶ ') +
            title(theme, 'BG') +
            detail(theme, `${jobs.length} jobs${counts}`) +
            warning;

          targets.push(null);

          if (!expanded) {
            return [fitLine(header, width)];
          }

          lines.push(header);
        } else {
          expanded = false;
        }

        const height = Math.max(1, Math.floor(tui.terminal.rows / 2) - jobs.length - lines.length);
        const indent = expanded ? '  ' : '';

        for (const job of jobs) {
          const open = view?.job === job;
          const quiet = silence(job, now);
          const warning = job.log.error ? 'log incomplete' : quiet && `no output for ${quiet}`;
          const text = warning || (!open && (job.partial?.trim() || job.last?.trim()));

          const prefix =
            indent + theme.fg('accent', open ? '▼ ' : '▶ ') + title(theme, `${jobId(job.id)} `);

          const status = isRunning(job) ? elapsed(job) : jobStatus(job, ID_PREFIX);
          const time = detail(theme, status);
          const prefixWidth = visibleWidth(prefix);

          const stopX =
            open && !job.controller.signal.aborted && width - STOP_WIDTH > prefixWidth
              ? width - STOP_WIDTH
              : undefined;

          const titleWidth = stopX === undefined ? width : stopX - 1;
          const available = titleWidth - prefixWidth - visibleWidth(time);
          const preview = text && available >= 8 ? ` · ${text}` : '';
          const reserved = Math.min(visibleWidth(preview), Math.floor(available / 2));
          const name = fitName(job.name, available - reserved);

          const line =
            prefix +
            title(theme, name) +
            time +
            (preview ? theme.fg(warning ? 'warning' : 'dim', preview) : '');

          lines.push(
            stopX === undefined
              ? line
              : `${fitLine(line, titleWidth, true)} ${theme.fg('error', STOP)}`,
          );

          targets.push({job, stopX});

          if (open && view && isRunning(job)) {
            for (const row of view.lines(height, theme)) {
              lines.push(`${indent}  ${row}`);
              targets.push(LOG_ROW);
            }
          }
        }

        return lines.map(line => fitLine(line, width));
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
