import {tmpdir} from 'node:os';
import path from 'node:path';

import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';

import {startSession} from '../app/lib/jobs.ts';
import {installWidget} from '../app/ui/widget.ts';

const previews = [
  'transforming (1,248 modules)',
  'Running api/invitations.test.ts…',
  'Local: http://localhost:5173/',
];

type Factory = Parameters<ExtensionContext['ui']['setWidget']>[1];

export default (pi: ExtensionAPI): void => {
  pi.on('session_start', (_event, ctx) => {
    const state = startSession(ctx.sessionManager.getSessionId());
    const now = Date.now();

    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== 'message' || entry.message.role !== 'assistant') {
        continue;
      }

      for (const part of entry.message.content) {
        if (part.type !== 'toolCall' || part.name !== 'bg_run') {
          continue;
        }

        const index = state.jobs.size;
        const id = `bg${index + 1}`;

        state.jobs.set(id, {
          id,
          group: 1,
          name: String(part.arguments['name']),
          command: String(part.arguments['command']),
          controller: new AbortController(),
          log: {
            path: path.join(tmpdir(), 'tests.txt'),
            open() {
              // the demo uses an existing file
            },
            append() {
              // the demo only reads a prepared log
            },
            close() {
              // no open file descriptor
            },
          },
          status: 'running',
          started: now - (49 - index) * 1000,
          lastOutput: now,
          last: previews[index] ?? '',
          checks: 0,
          persistent: false,
          pattern: undefined,
          matches: [],
          wakes: 0,
          ready: false,
        });
      }
    }

    const setWidget = (key: string, factory: Factory | string[]): void => {
      if (typeof factory !== 'function') {
        ctx.ui.setWidget(key, factory);
        return;
      }

      ctx.ui.setWidget(key, (tui, theme) => {
        const widget = factory(tui, theme);
        widget.render(tui.terminal.columns);

        widget.handleMouse?.({
          type: 'click',
          button: 'left',
          screenX: 0,
          screenY: 1,
          shift: false,
          alt: false,
          ctrl: false,
          x: 0,
          y: 1,
          width: tui.terminal.columns,
          height: 3,
        });

        return widget;
      });
    };

    installWidget({...ctx, ui: {...ctx.ui, setWidget}}, state);
  });
};
