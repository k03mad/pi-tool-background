import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {SessionEntry} from '@earendil-works/pi-coding-agent';

import {
  duration,
  jobName,
  jobStatus,
  summary,
  findJob,
  endSession,
  startSession,
  stopJob,
  restoreNumber,
  USER_STOP,
} from '../../app/lib/jobs.ts';
import {setup} from '../helpers.ts';

test('releases dependent jobs once, propagates skips and allows explicit failure handlers', async t => {
  const {run, state, procs} = await setup(t);
  const first = run();
  const second = run({depends_on: ['#1', 'BG:1']});
  const third = run({depends_on: ['2'], on_failure: 'run'});
  const handler = run({depends_on: ['1'], on_failure: 'run'});
  assert.equal(jobStatus(second), 'waiting for #1');
  assert.equal(findJob(state, ' bg:1 '), first);
  assert.match(summary(handler), /run on failure/u);
  assert.equal(procs.size, 1);
  procs.get(first.command)?.finish(2);
  await first.done;
  assert.equal(jobStatus(second), 'skipped: #1 exit 2');
  assert.equal(third.status, 'skipped');
  assert.equal(handler.status, 'running');
  const skipped = run({depends_on: ['#1']});
  assert.equal(skipped.pending, false);
  procs.get(handler.command)?.fail('bad');
  await handler.done;
  assert.equal(handler.error, 'bad');
  assert.throws(() => run({depends_on: ['missing']}), /Unknown/u);
  const service = run({persistent: true});
  assert.throws(() => run({depends_on: [service.id]}), /persistent/u);
});

test('waits for all distinct parents, including when a failure handler can run', async t => {
  const {run, procs, state} = await setup(t);
  const first = run();
  const second = run();
  const child = run({depends_on: ['#1', '#2']});
  procs.get(first.command)?.finish(0);
  await first.done;
  assert.equal(jobStatus(child), 'waiting for #2');
  assert.ok(!procs.has(child.command));
  procs.get(second.command)?.finish(0);
  await second.done;
  assert.ok(procs.has(child.command));
  const failed = run();
  const handler = run({depends_on: [failed.id, child.id], on_failure: 'run'});
  procs.get(failed.command)?.finish(1);
  await failed.done;
  assert.equal(jobStatus(handler), 'waiting for #3');
  assert.ok(!procs.has(handler.command));
  stopJob(state, child);
  await child.done;
  assert.equal(handler.status, 'skipped');
  assert.ok(!procs.has(handler.command));
});

test('launches after success and never starts cancelled jobs', async t => {
  const {run, state, procs} = await setup(t);
  const parent = run();
  const child = run({depends_on: ['1']});
  const cancelled = run({depends_on: ['1']});
  stopJob(state, cancelled, USER_STOP);
  assert.equal(jobStatus(cancelled), USER_STOP);
  procs.get(parent.command)?.finish(0);
  await parent.done;
  assert.equal(child.status, 'running');
  stopJob(state, child);
  await child.done;
  assert.equal(child.status, 'stopped');
  assert.equal(run({depends_on: ['2'], on_failure: 'run'}).status, 'skipped');
});

test('restores numbering, transfers active jobs during reload and stops abandoned sessions', async t => {
  const {run, state} = await setup(t);
  t.mock.timers.enable({apis: ['setTimeout']});

  restoreNumber(state, [
    {type: 'custom'},
    ...['bg7', 'bad', undefined].map(id => ({
      type: 'message',
      message: {role: 'toolResult', toolName: 'bg_run', details: id ? {id} : undefined},
    })),
  ] as SessionEntry[]);

  const job = run();
  assert.equal(job.id, 'bg8');
  endSession(state, true);
  assert.throws(() => run(), /not active/u);
  assert.equal(startSession(state.sessionId), state);
  t.mock.timers.tick(60_001);
  assert.ok(!job.controller.signal.aborted);
  endSession(state, true);
  t.mock.timers.tick(60_001);
  await job.done;
  assert.equal(job.status, 'stopped');
  assert.notEqual(startSession(state.sessionId), state);
});

test('formats durations and clips long commands at character boundaries', () => {
  assert.deepEqual(
    [-1, 60_000, 61_000, 3_600_000, 3_660_000].map(n => duration(n)),
    ['0s', '1m', '1m1s', '1h', '1h1m'],
  );

  assert.equal(jobName({command: 'a\n b'}), 'a b');
  assert.equal(jobName({command: '😀'.repeat(151)}), `${'😀'.repeat(149)}…`);
  assert.equal(jobName({}), '');
});
