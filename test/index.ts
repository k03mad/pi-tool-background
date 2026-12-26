import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

import background from '../app/index.ts';
import {endSession, stopJob, USER_STOP} from '../app/lib/jobs.ts';

import {setup} from './helpers.ts';

test('hands live jobs across a reload but stops them on regular shutdown', async t => {
  const {root, run, state, procs} = await setup(t);
  const parent = run();
  const child = run({depends_on: ['1']});
  endSession(state, true);
  const on = t.mock.fn();
  const registerTool = t.mock.fn();
  background({on, registerTool, registerMessageRenderer: t.mock.fn()} as unknown as ExtensionAPI);

  const ctx = {
    mode: 'print',
    sessionManager: {
      getSessionId: (): string => root,
      getEntries: (): unknown[] => [],
      getBranch: (): unknown[] => [],
    },
  };

  const emit = (key: string, reason: string): void =>
    on.mock.calls.find(c => c.arguments[0] === key)?.arguments[1]({reason}, ctx);

  emit('session_start', 'reload');
  emit('session_shutdown', 'reload');
  emit('session_start', 'reload');
  assert.equal(parent.controller.signal.aborted, false);
  const status = registerTool.mock.calls[1]?.arguments[0];
  const list = await status.execute('', {});
  assert.equal(list.details.brief, '1 running · 1 waiting · 2 total');
  emit('session_shutdown', 'quit');
  assert.ok(parent.controller.signal.aborted);
  await parent.done;
  assert.equal(parent.status, 'stopped');
  assert.equal(child.status, 'stopped');
  assert.equal(procs.has(child.command), false);
});

test('reattaches on reload, lists queued and running jobs and stops jobs idempotently', async t => {
  const {root, run, state, procs} = await setup(t);
  const on = t.mock.fn();
  const registerTool = t.mock.fn();
  const sendMessage = t.mock.fn();

  background({
    on,
    registerTool,
    registerMessageRenderer: t.mock.fn(),
    sendMessage,
  } as unknown as ExtensionAPI);

  const ctx = {
    sessionManager: {
      getSessionId: (): string => root,
      getBranch: (): unknown[] => [],
      getEntries: (): unknown[] => [],
    },
    mode: 'print',
    ui: {setWidget: t.mock.fn()},
  };

  const emit = (key: string): void =>
    on.mock.calls.find(c => c.arguments[0] === key)?.arguments[1]({}, ctx);

  const status = registerTool.mock.calls[1]?.arguments[0];
  const kill = registerTool.mock.calls[2]?.arguments[0];
  emit('session_shutdown');
  emit('session_start');
  const empty = await status.execute('', {});
  assert.match(empty.content[0].text, /No background/u);
  emit('session_shutdown');
  const job = run({command: `echo ${'x'.repeat(60_000)}`});
  procs.get(job.command)?.send(Buffer.from('hello\n'));
  run({depends_on: ['1']});
  endSession(state, true);
  ctx.mode = 'tui';
  emit('session_start');
  assert.equal(ctx.ui.setWidget.mock.calls[0]?.arguments[0], 'background-jobs');
  emit('agent_start');
  emit('session_tree');

  try {
    const list = await status.execute('', {});
    assert.equal(list.details.brief, '1 running · 1 waiting · 2 total');
    assert.match(list.content[0].text, /Older jobs omitted/u);
    const single = await status.execute('', {id: '#1'});
    assert.match(single.details.brief, /hello/u);
    const child = await status.execute('', {id: '2'});
    assert.match(child.details.brief, /waiting/u);
    const stop = await kill.execute('', {id: '2'});
    assert.equal(stop.details.brief, 'Stopped');
    const again = await kill.execute('', {id: '2'});
    assert.match(again.content[0].text, /already/u);
    // a widget click can abort the process before bg_kill observes its exit
    stopJob(state, job, USER_STOP);
    const concurrent = await kill.execute('', {id: '1'});
    assert.equal(concurrent.details.brief, 'stopped by user');

    await assert.rejects(
      registerTool.mock.calls[0]?.arguments[0].execute('id', {}, AbortSignal.abort()),
      {name: 'AbortError'},
    );
  } finally {
    emit('session_shutdown');
  }
});
