import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ExtensionAPI, ExtensionToolContext} from '@earendil-works/pi-coding-agent';

import {backend, executeShell} from '../../app/lib/bash.ts';
import {setup} from '../helpers.ts';

test('requires the built-in bash backend, applies cwd, prefix and regex and reports queued and skipped jobs', async t => {
  const {root, state} = await setup(t);

  const ctx = {
    cwd: root,
    sessionManager: {getSessionFile: () => null, getSessionId: () => root},
  } as unknown as ExtensionToolContext;

  const active: string[] = [];

  const pi = {
    getActiveTools: () => active,
    getAllTools: () => [{name: 'bash', sourceInfo: {path: 'builtin:bash'}}],
    getSettings: () => ({shellCommandPrefix: 'export VALUE=abc'}),
  } as unknown as ExtensionAPI;

  const args = {command: 'echo test', wake_on: '(?i)ready', cwd: 'work'};
  await assert.rejects(executeShell(state, pi, 'id', args, t.signal, ctx), /built-in/u);
  assert.throws(() => backend(pi)('cmd', root, {onData: t.mock.fn()}), /built-in/u);
  active.push('bash');

  await assert.rejects(
    executeShell(state, pi, 'id', {...args, wake_on: '['}, t.signal, ctx),
    SyntaxError,
  );

  const run = await executeShell(state, pi, 'id', args, t.signal, ctx);
  assert.equal(run.details.action, 'Started');
  const job = state.jobs.get('bg1');
  assert.ok(job);
  assert.ok(job.pattern?.test('READY'));
  const child = {command: 'second', depends_on: ['1'], wake_on: 'ok'};
  const queued = await executeShell(state, pi, 'id', child, t.signal, ctx);
  assert.equal(queued.details.action, 'Queued');
  assert.match(state.jobs.get('bg2')?.spawn?.command ?? '', /VALUE=abc/u);
  job.controller.abort();
  await job.done;

  const skipped = await executeShell(
    state,
    pi,
    'id',
    {command: 'third', depends_on: ['1']},
    undefined,
    ctx,
  );

  assert.equal(skipped.details.action, 'Skipped');
});
