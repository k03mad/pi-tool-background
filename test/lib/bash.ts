import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';

import type {ExtensionAPI, ExtensionToolContext} from '@earendil-works/pi-coding-agent';

import {backend, executeShell} from '../../app/lib/bash.ts';
import {setup} from '../helpers.ts';

test('requires the built-in bash backend, applies cwd, prefix and regex and reports queued and skipped jobs', async t => {
  const {root, state, procs} = await setup(t);
  delete process.env['PYTHONUNBUFFERED'];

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

  const overridden = {
    ...pi,
    getAllTools: () => [{name: 'bash', sourceInfo: {path: 'extension:bash'}}],
    getSettings: (): never => {
      throw new Error('unexpected backend access');
    },
  } as unknown as ExtensionAPI;

  await assert.rejects(executeShell(state, overridden, 'id', args, t.signal, ctx), /built-in/u);
  assert.throws(() => backend(overridden)(':', root, {onData: t.mock.fn()}), /built-in/u);
  assert.equal(state.jobs.size, 0);
  assert.equal(procs.size, 0);

  await assert.rejects(
    executeShell(state, pi, 'id', {...args, wake_on: '['}, t.signal, ctx),
    SyntaxError,
  );

  const run = await executeShell(state, pi, 'id', args, t.signal, ctx);
  assert.equal(run.details.action, 'Started');
  const [command, proc] = procs.entries().next().value ?? [];
  assert.match(command ?? '', /export VALUE=abc[\s\S]*echo test/u);
  assert.equal(proc?.cwd, path.resolve(root, 'work'));
  assert.equal(proc?.env?.['PYTHONUNBUFFERED'], '1');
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
  process.env['PYTHONUNBUFFERED'] = 'custom';
  await executeShell(state, pi, 'id', {command: 'fourth'}, t.signal, ctx);
  assert.equal([...procs.values()].at(-1)?.env?.['PYTHONUNBUFFERED'], 'custom');
});
