import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {test, type TestContext} from 'node:test';

import {createBashToolDefinition, type ExtensionAPI} from '@earendil-works/pi-coding-agent';

import background from '../../app/index.ts';
import {setup} from '../helpers.ts';

interface Result {
  content: [{text: string}];
  details: {id: string; log: string};
}

interface Tool {
  execute: (
    id: string,
    args: object,
    signal?: AbortSignal,
    update?: (result: Result) => void,
    ctx?: object,
  ) => Promise<Result>;
}

interface Session {
  root: string;
  ctx: object;
  tool: (name: string) => Tool;
  move: () => void;
  finished: Promise<string>;
  shortcut: string | undefined;
  warnings: number;
}

const session = async (
  t: TestContext,
  source = 'builtin:bash',
  config = '{"backgroundShortcutEnabled":true}',
): Promise<Session> => {
  const {root} = await setup(t);
  await writeFile(`${root}/pi-tool-background.json`, config);
  const path = source === 'custom' ? 'builtin:bash' : source;
  const on = t.mock.fn();
  const registerShortcut = t.mock.fn();
  const registerTool = t.mock.fn();
  const finished = Promise.withResolvers<string>();

  const ctx = {
    cwd: root,
    mode: 'tui',
    ui: {setWidget: t.mock.fn(), notify: t.mock.fn()},
    sessionManager: {
      getSessionId: (): string => root,
      getSessionFile: (): null => null,
      getEntries: (): unknown[] => [],
      getBranch: (): unknown[] => [],
    },
  };

  const tool = (name: string): Tool =>
    registerTool.mock.calls.find(c => c.arguments[0].name === name)?.arguments[0];

  background({
    on,
    registerShortcut,
    registerTool,
    registerMessageRenderer: t.mock.fn(),
    sendMessage: (message: {content: string}) => finished.resolve(message.content),
    getSettings: () => ({shellCommandPrefix: 'export PREFIX=ready'}),
    getActiveTools: () => ['bash'],
    getAllTools: () => [
      {
        name: 'bash',
        sourceInfo: {path: tool('bash') ? 'background' : path},
        promptGuidelines:
          source === 'custom' ? undefined : createBashToolDefinition(root).promptGuidelines,
      },
      {name: 'bg_run', sourceInfo: {path: 'background'}},
    ],
  } as unknown as ExtensionAPI);

  const emit = (key: string): void =>
    on.mock.calls.filter(c => c.arguments[0] === key).forEach(c => c.arguments[1]({}, ctx));

  emit('session_start');
  t.after(() => emit('session_shutdown'));
  const move = (): void => registerShortcut.mock.calls[0]?.arguments[1].handler(ctx);

  return {
    root,
    ctx,
    tool,
    move,
    finished: finished.promise,
    shortcut: registerShortcut.mock.calls[0]?.arguments[0],
    warnings: ctx.ui.notify.mock.callCount(),
  };
};

for (const [config, warnings] of [
  ['{}', 0],
  ['{"backgroundShortcutEnabled":false,"backgroundShortcut":"ctrl+j"}', 0],
  ['{"backgroundShortcut":"ctrl+j"}', 0],
  ['{"backgroundShortcutEnabled":"true"}', 1],
  ['{"backgroundShortcut":true}', 1],
  ['{', 1],
  ['{"backgroundShortcut":42}', 1],
  ['{"backgroundShortcut":"invalid"}', 1],
] as const) {
  test(`leaves the shortcut disabled for ${config}`, async t => {
    const result = await session(t, 'builtin:bash', config);

    assert.equal(result.shortcut, undefined);
    assert.equal(result.warnings, warnings);
  });
}

test('uses a custom shortcut instead of Ctrl+B', async t => {
  const result = await session(
    t,
    'builtin:bash',
    '{"backgroundShortcutEnabled":true,"backgroundShortcut":"ctrl+j"}',
  );

  assert.equal(result.shortcut, 'ctrl+j');
});

test(
  'hands off the same shell and reports its subsequent output and exit code',
  {timeout: 5000},
  async t => {
    const {root, ctx, tool, move, finished, shortcut} = await session(t);
    assert.equal(shortcut, 'ctrl+b');
    const ready = Promise.withResolvers<string>();

    const command =
      'echo $$ >> runs; echo "$PREFIX"; while ! test -f go; do sleep 0.01; done; echo after >&2; exit 7';

    const result = tool('bash').execute(
      'call',
      {command, timeout: 4},
      t.signal,
      update => {
        if (update.content[0]?.text.includes('ready')) {
          ready.resolve('ready');
        }
      },
      ctx,
    );

    await ready.promise;

    move();
    const reply = await result;
    assert.match(reply.content[0].text, /#1.*log.*earlier/iu);
    assert.equal(reply.details.id, 'bg1');
    await writeFile(`${root}/go`, '');
    await finished;

    assert.match(await readFile(`${root}/runs`, 'utf8'), /^\d+\n$/u);
    assert.equal(await readFile(reply.details.log, 'utf8'), 'after\n');
    const status = await tool('bg_status').execute('', {id: '#1'});
    assert.match(status.content[0].text, /exit 7/u);
  },
);

test('bg_kill stops a handed-off process', async t => {
  const {ctx, tool, move} = await session(t);
  const result = tool('bash').execute('call', {command: 'sleep 10'}, t.signal, undefined, ctx);
  move();
  await result;

  const stop = await tool('bg_kill').execute('', {id: '#1'});

  assert.match(stop.content[0].text, /stopped/u);
});

test('keeps the original timeout after handoff', {timeout: 5000}, async t => {
  const {ctx, tool, move, finished} = await session(t);

  const result = tool('bash').execute(
    'call',
    {command: 'sleep 10', timeout: 0.1},
    t.signal,
    undefined,
    ctx,
  );

  move();
  await result;
  await finished;

  const status = await tool('bg_status').execute('', {id: '#1'});
  assert.match(status.content[0].text, /timeout:0\.1/u);
});

test('keeps cancelled commands in the foreground', async t => {
  const {ctx, tool, move} = await session(t);
  const controller = new AbortController();

  const result = tool('bash').execute(
    'call',
    {command: 'sleep 10'},
    controller.signal,
    undefined,
    ctx,
  );

  controller.abort();
  move();

  await assert.rejects(result, /Command aborted/u);
  const status = await tool('bg_status').execute('', {});
  assert.match(status.content[0].text, /No background jobs/u);
});

test('leaves nested calls in the foreground', async t => {
  const {ctx, tool, move} = await session(t);

  const result = tool('bash').execute(
    'call/1',
    {command: 'echo "$PREFIX"'},
    t.signal,
    undefined,
    ctx,
  );

  move();

  const reply = await result;
  assert.match(reply.content[0].text, /ready/u);
});

test('keeps running in the foreground if the log cannot open', async t => {
  const {ctx, root, tool, move} = await session(t);
  await writeFile(`${root}/tool-background`, '');
  const result = tool('bash').execute('call', {command: 'echo ok'}, t.signal, undefined, ctx);

  move();

  const reply = await result;
  const status = await tool('bg_status').execute('', {});
  assert.match(reply.content[0].text, /ok/u);
  assert.match(status.content[0].text, /No background jobs/u);
});

for (const source of ['remote', 'custom']) {
  test(`does not replace a ${source} bash implementation`, async t => {
    const {tool} = await session(t, source);

    assert.equal(tool('bash'), undefined);
  });
}

test('keeps concurrent shell calls in the foreground', async t => {
  const {ctx, tool, move} = await session(t);

  const calls = ['one', 'two'].map(id =>
    tool('bash').execute(id, {command: `echo ${id}`}, t.signal, undefined, ctx),
  );

  move();

  const replies = await Promise.all(calls);

  assert.deepEqual(
    replies.map(reply => reply.content[0].text.trim()),
    ['one', 'two'],
  );
});
