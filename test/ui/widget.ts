import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionContext} from '@earendil-works/pi-coding-agent';

import {installWidget} from '../../app/ui/widget.ts';
import {setup, theme} from '../helpers.ts';

test('expands, scrolls and follows output; invalidates stale hit targets and stops only on a single click', async t => {
  const {run, state, procs} = await setup(t);
  const setWidget = t.mock.fn();
  const requestRender = t.mock.fn();
  const widget = installWidget({ui: {setWidget}} as unknown as ExtensionContext, state);
  const view = setWidget.mock.calls[0]?.arguments[1]({terminal: {rows: 12}, requestRender}, theme);

  const click = (x: number, y: number, clickCount?: number): unknown =>
    view.handleMouse({x, y, type: 'click', button: 'left', clickCount});

  const render = (): string => view.render(60).join('\n');
  assert.equal(render(), '');
  const job = run({name: 'one long label, '.repeat(5)});
  widget.redraw();
  assert.match(render(), /BG:1/u);
  click(0, 0);
  assert.match(render(), /no output yet/u);
  const proc = procs.get(job.command);
  assert.ok(proc);
  proc.send(Buffer.from(Array.from({length: 20}, (_, i) => `line ${i}`).join('\n')));
  job.lastOutput++;
  assert.match(render(), /line 19/u);
  assert.equal(click(0, 1), undefined);

  for (const wheelDelta of [1, -4, 4]) {
    view.handleMouse({type: 'wheel', y: 1, wheelDelta});
    assert.match(render(), wheelDelta < 0 ? /line 11/u : /line 19/u);
  }

  click(59, 0, 2);
  assert.ok(!job.controller.signal.aborted);
  assert.match(render(), /line 19/u);
  proc.send(Buffer.from('\nlatest\n'));
  assert.match(render(), /latest/u);
  click(0, 0);
  render();
  view.invalidate();
  assert.equal(click(59, 0), undefined);
  render();
  click(59, 0);
  await job.done;
  assert.equal(render(), '');
  widget.dispose();
  assert.equal(setWidget.mock.calls.at(-1)?.arguments[1], undefined);
});

test('collapses large groups, reports silence and handles missing log files and narrow terminals', async t => {
  const {run, state} = await setup(t);
  const setWidget = t.mock.fn();
  const widget = installWidget({ui: {setWidget}} as unknown as ExtensionContext, state);

  const view = setWidget.mock.calls[0]?.arguments[1](
    {terminal: {rows: 24}, requestRender: t.mock.fn()},
    theme,
  );

  const first = run();
  run();
  run();
  run();
  assert.doesNotMatch(view.render(80)[0], /waiting|silent/u);
  first.lastOutput = Date.now() - 700_000;
  first.log.path += '-missing';
  const second = run({depends_on: ['1']});
  second.log.error = new Error('failed');
  assert.equal(view.render(0)[0], '');
  assert.match(view.render(80)[0], /1 silent/u);

  for (const y of [0, 1]) {
    view.handleMouse({type: 'click', button: 'left', x: 0, y});
    view.render(80);
  }

  const text = view.render(80).join('\n');
  assert.match(text, /ENOENT/u);
  assert.match(text, /log incomplete/u);
  assert.match(text, /waiting/u);
  view.render(12);
  widget.dispose();
});
