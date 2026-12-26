import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';

import {stopJob, USER_STOP} from '../../app/lib/jobs.ts';
import {listen, silence, tick} from '../../app/lib/notifications.ts';
import {setup} from '../helpers.ts';

test('catches a partial readiness prompt once, resets silence checks and caps wakeups', async t => {
  const {state, run, procs} = await setup(t);
  const sendMessage = t.mock.fn();
  const pi = {sendMessage} as unknown as ExtensionAPI;
  const job = run({persistent: true}, /ready/u);
  const proc = procs.get(job.command);
  assert.ok(proc);
  tick(pi, state, job.lastOutput + 3_600_000);
  assert.equal(job.checks, 3);
  assert.match(sendMessage.mock.calls[0]?.arguments[0].content, /No output/u);
  proc.send(Buffer.from('ready'));
  tick(pi, state);
  tick(pi, state);
  assert.equal(job.wakes, 1);
  assert.equal(job.checks, 0);
  assert.equal(silence(job, job.lastOutput + 3_600_000), undefined);
  proc.send(Buffer.from('\n'));
  tick(pi, state);
  assert.equal(job.wakes, 1);

  for (let i = 0; i < 12; i++) {
    proc.send(Buffer.from('ready\n'.repeat(25)));
    tick(pi, state);
  }

  assert.equal(job.wakes, 10);
  assert.match(sendMessage.mock.calls.at(-1)?.arguments[0].content, /Reached 10/u);
  proc.finish(0);
  await job.done;
  tick(pi, state);
  assert.equal(sendMessage.mock.calls.at(-1)?.arguments[0].details.rows[0].kind, 'warning');
});

test('batches successes, flushes failures and skips immediately, and includes pending peers after the hold period', async t => {
  const {state, run, procs} = await setup(t);
  const sendMessage = t.mock.fn();
  const pi = {sendMessage} as unknown as ExtensionAPI;
  const first = run();
  const second = run();
  const failed = run({name: 'compile'});
  run({depends_on: [failed.id]});
  procs.get(first.command)?.finish(0);
  await first.done;
  tick(pi, state);
  assert.equal(sendMessage.mock.callCount(), 0);
  tick(pi, state, Date.now() + 120_001);
  assert.match(sendMessage.mock.calls[0]?.arguments[0].content, /Still running/u);
  procs.get(second.command)?.finish(0);
  procs.get(failed.command)?.finish(1);
  await Promise.all([second.done, failed.done]);
  assert.equal(tick(pi, state), false);
  const report = sendMessage.mock.calls.at(-1)?.arguments[0];
  assert.match(report.content, /skipped/u);

  assert.deepEqual(
    report.details.rows.map((r: {kind: string}) => r.kind),
    ['success', 'error', 'skipped'],
  );
});

test('warns once for a damaged log, caps large messages and distinguishes user stops from agent cancellation', async t => {
  const {state, run, procs} = await setup(t);
  const sendMessage = t.mock.fn();
  const pi = {sendMessage} as unknown as ExtensionAPI;
  const job = run({}, /match/u);
  job.log.error = new Error('disk full');
  tick(pi, state);
  tick(pi, state);
  assert.equal(sendMessage.mock.callCount(), 1);
  procs.get(job.command)?.send(Buffer.from(`match ${'a'.repeat(5000)}\n`.repeat(20)));
  tick(pi, state);
  assert.match(sendMessage.mock.calls.at(-1)?.arguments[0].content, /Truncated/u);
  const waiting = run({depends_on: [job.id]});
  stopJob(state, waiting);
  tick(pi, state);
  assert.equal(sendMessage.mock.calls.at(-1)?.arguments[1].triggerTurn, false);
  stopJob(state, job, USER_STOP);
  tick(pi, state);
  await job.done;
  tick(pi, state);
  assert.match(sendMessage.mock.calls.at(-1)?.arguments[0].content, /stopped by the user/u);
});

test('listener redraws on changes, sends urgent reports and stops its timer on dispose', async t => {
  const {state, run, procs} = await setup(t);
  const sendMessage = t.mock.fn();
  const redraw = t.mock.fn();
  t.mock.timers.enable({apis: ['setInterval']});
  const listener = listen({sendMessage} as unknown as ExtensionAPI, state, redraw);
  const job = run();
  listener.changed();
  t.mock.timers.tick(1000);
  procs.get(job.command)?.fail(new Error('offline'));
  await job.done;
  listener.changed(job);
  assert.equal(sendMessage.mock.callCount(), 1);
  listener.dispose();
  const before = redraw.mock.callCount();
  t.mock.timers.tick(3000);
  assert.equal(redraw.mock.callCount(), before);
});
