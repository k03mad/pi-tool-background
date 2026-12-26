import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionAPI, SessionEntry} from '@earendil-works/pi-coding-agent';
import type {Component} from '@earendil-works/pi-tui';

import {createRenderers} from '../../app/ui/render.ts';
import {theme} from '../helpers.ts';

const text = (view: Component | undefined, width = 80): string => {
  assert.ok(view);
  view.invalidate();
  return view.render(width).join('\n').trim();
};

test('groups streaming jobs once, refreshes mixed outcomes and restores historical calls', t => {
  const on = t.mock.fn();

  const render = createRenderers({
    on,
    registerMessageRenderer: t.mock.fn(),
  } as unknown as ExtensionAPI);

  const tool = render.tool('bg_run');

  const emit = (key: string, event: object): void =>
    on.mock.calls.find(c => c.arguments[0] === key)?.arguments[1](event);

  const ctx = {
    toolCallId: 'a',
    invalidate: t.mock.fn(),
    expanded: false,
    isError: false,
    isPartial: false,
    outputPad: 1,
  } as unknown as Parameters<NonNullable<typeof tool.renderCall>>[2];

  const message = {
    role: 'assistant',
    content: [
      {type: 'text', text: 'intro'},
      {type: 'toolCall', name: 'other'},
      ...['a', 'b'].map(id => ({
        type: 'toolCall',
        id,
        name: 'bg_run',
        arguments: {command: `echo ${id}`},
      })),
    ],
  };

  emit('message_end', {message: {role: 'toolResult', toolCallId: 'unrelated'}});

  emit('message_update', {
    message: {role: 'assistant', content: [{type: 'toolCall', name: 'bg_run', id: 'a'}]},
  });

  assert.match(text(tool.renderCall?.({}, theme, ctx)), /\.\.\./u);
  emit('message_update', {message});
  emit('message_end', {message});
  const call = (): string => text(tool.renderCall?.({}, theme, ctx));
  assert.match(call(), /2 jobs starting/u);
  assert.equal(text(tool.renderCall?.({}, theme, {...ctx, toolCallId: 'b'})), '');

  assert.equal(
    text(
      tool.renderResult?.(
        {content: [], details: {}},
        {expanded: false, isPartial: false},
        theme,
        ctx,
      ),
    ),
    '',
  );

  const results = ['a', 'b'].map((toolCallId, i) => ({
    role: 'toolResult',
    toolCallId,
    toolName: 'bg_run',
    isError: false,
    details: {id: `bg${i + 1}`, action: 'Started'},
  }));

  for (const result of results) {
    emit('tool_execution_end', {...result, result});
    emit('message_end', {message: result});
  }

  assert.match(call(), /2 jobs started/u);

  render.restore([
    {type: 'message', message},
    ...results.map(m => ({type: 'message', message: m})),
    {type: 'custom_message'},
  ] as SessionEntry[]);

  assert.match(call(), /BG:1/u);

  emit('message_end', {
    message: {...results[1], details: {id: 'bg3', action: 'Skipped', reason: 'skipped: #1 exit 1'}},
  });

  assert.match(call(), /skipped/u);
  emit('message_end', {message: {...message, stopReason: 'aborted'}});
  assert.match(call(), /\$/u);
  emit('message_end', {message: {role: 'user'}});
  render.restore([{type: 'message', message}] as SessionEntry[]);
  assert.match(call(), /\.\.\./u);
});

test('renders expanded commands, terse statuses, errors and grouped completion notifications', t => {
  const registerMessageRenderer = t.mock.fn();

  const render = createRenderers({
    on: t.mock.fn(),
    registerMessageRenderer,
  } as unknown as ExtensionAPI);

  const message = registerMessageRenderer.mock.calls[0]?.arguments[1];

  const rows = ['success', 'success', 'error', 'warning', 'stopped', 'skipped'].map((kind, i) => ({
    kind,
    name: 'a very long task name',
    id: `#${i}`,
    status: 'exit 0 · 1s',
    last: 'tail',
  }));

  assert.match(text(message({}, {expanded: true, outputPad: 1}, theme)), /BG/u);
  const short = {details: {rows: [{kind: 'warning', name: 'job', status: 'silent', id: 'bg1'}]}};
  assert.match(text(message(short, {expanded: false, outputPad: 1}, theme)), /silent/u);
  const unnamed = {kind: 'success', id: 'bg1', status: 'exit 0'};
  const group = {details: {rows: [unnamed, rows[1]]}};
  assert.match(text(message(group, {expanded: false, outputPad: 1}, theme)), /BG:1\s+…/u);
  const data = {details: {rows}, content: 'complete output'};
  assert.match(text(message(data, {expanded: false, outputPad: 1}, theme), 24), /jobs completed/u);
  assert.match(text(message(data, {expanded: true, outputPad: 1}, theme)), /complete output/u);
  assert.match(text(message({details: {rows: rows.slice(0, 1)}}, {outputPad: 1}, theme)), /done/u);

  for (const name of ['bg_run', 'bg_kill', 'bg_status'] as const) {
    const tool = render.tool(name);

    for (const expanded of [true, false]) {
      const ctx = {
        toolCallId: 'x',
        isError: false,
        expanded,
        outputPad: 1,
        isPartial: true,
      } as Parameters<NonNullable<typeof tool.renderCall>>[2];

      const label = text(
        tool.renderCall?.({command: 'echo hi', cwd: 'work', id: 'bg1'}, theme, ctx),
      );

      assert.match(label, name === 'bg_run' ? /echo hi/u : /BG:1/u);

      if (name === 'bg_status') {
        assert.match(text(tool.renderCall?.(undefined, theme, ctx)), /BG/u);
      }

      if (expanded) {
        assert.match(label, /work/u);
      }

      for (const details of [
        {id: 'bg1', reason: 'waiting for #2'},
        {id: 'bg1', action: 'Started'},
        {id: 'bg2'},
        {brief: 'Stopped'},
        {},
      ]) {
        const rendered = text(
          tool.renderResult?.(
            {content: [{type: 'text', text: 'answer'}], details},
            {expanded, isPartial: false},
            theme,
            ctx,
          ),
        );

        assert.ok(rendered);

        if (expanded) {
          assert.match(rendered, /answer/u);
        }
      }
    }
  }
});
