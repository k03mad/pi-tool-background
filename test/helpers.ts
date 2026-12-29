import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {TestContext} from 'node:test';

import type {BashOperations, Theme} from '@earendil-works/pi-coding-agent';

import {
  advance,
  endSession,
  startSession,
  track,
  type Job,
  type Args,
  type State,
} from '../app/lib/jobs.ts';

export const theme = {
  fg: (_: string, s: string) => s,
  bg: (_: string, s: string) => s,
  bold: (s: string) => s,
} as Theme;

interface ProcessStub {
  cwd: string;
  env: NodeJS.ProcessEnv | undefined;
  send: (data: Buffer) => void;
  finish: (code: number) => void;
  fail: (e: unknown) => void;
}

export const setup = async (
  t: TestContext,
): Promise<{
  root: string;
  state: State;
  run: (args?: Partial<Args>, pattern?: RegExp) => Job;
  procs: Map<string, ProcessStub>;
}> => {
  const root = await mkdtemp(path.join(tmpdir(), 'jobs-'));
  t.mock.property(process, 'env', {...process.env, PI_SESSION_TEMP: root});
  process.env['PI_CODING_AGENT_DIR'] = root;
  const state = startSession(root);

  const procs = new Map<string, ProcessStub>();

  const exec: BashOperations['exec'] = (command, cwd, {onData, signal, env}) =>
    new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), {once: true});

      procs.set(command, {
        cwd,
        env,
        send: onData,
        finish: exitCode => resolve({exitCode}),
        fail: reject,
      });
    });

  state.changed = (): void => advance(state, exec);

  t.after(async () => {
    endSession(state, false);
    await Promise.all([...state.jobs.values()].map(job => job.done));
    await rm(root, {recursive: true, force: true});
  });

  return {
    root,
    state,
    procs,
    run(args, pattern): Job {
      const command = args?.command ?? `task ${state.next}`;
      return track(state, {command, ...args}, pattern, {command, cwd: root, env: undefined});
    },
  };
};
