import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {test} from 'node:test';

import {createLog, lineReader, readRows, tail} from '../../app/lib/logs.ts';
import {setup} from '../helpers.ts';

test('decodes split UTF-8 once and bounds unfinished lines', () => {
  const lines: string[] = [];
  const read = lineReader(line => lines.push(line));
  const bytes = Buffer.from('é\r\n\n\u001B[31mred\t!\rpartial');
  assert.equal(read(bytes.subarray(0, 1)), '');
  assert.equal(read(bytes.subarray(1)), 'partial');
  assert.deepEqual(lines, ['é', 'red  !']);
  assert.equal(read(Buffer.from('x'.repeat(9000))).length, 8192);
});

test('keeps raw bytes but cleans paged views and pins offsets while output grows', async t => {
  await setup(t);
  const log = createLog('sid');
  log.append(Buffer.from('ignored'));
  assert.match(tail({log}), /unavailable/u);
  log.open();
  assert.equal(tail({log}), '(no output)');
  const raw = 'one\rtwo\r\nthree\nfour';
  log.append(Buffer.from(raw));
  const last = readRows(log.path, undefined, -2);
  assert.deepEqual(last.lines, ['three', 'four']);
  assert.deepEqual(readRows(log.path, last.start, -2).lines, ['one', 'two']);
  log.append(Buffer.from('\nfive\n'));
  log.close();
  log.close();
  assert.deepEqual(readRows(log.path, last.start, 2).lines, ['three', 'four']);
  assert.match(tail({log}, 1), /Tail only.*\nfive/u);
  assert.equal(await readFile(log.path, 'utf8'), `${raw}\nfive\n`);
  delete process.env['PI_SESSION_TEMP'];
  assert.doesNotMatch(createLog('../bad').path, /bad/u);
});

test('records short writes and close failures instead of crashing the job', async t => {
  await setup(t);
  const log = createLog('sid');
  log.open();
  const close = fs.closeSync;
  const write = t.mock.method(fs, 'writeSync', () => 0);

  const finish = t.mock.method(fs, 'closeSync', (fd: number) => {
    Reflect.apply(close, fs, [fd]);
    throw new Error('close failed');
  });

  syncBuiltinESMExports();

  try {
    log.append(Buffer.from('x'));
    log.close();
    assert.equal(log.error?.message, 'Empty log write');
  } finally {
    write.mock.restore();
    finish.mock.restore();
    syncBuiltinESMExports();
  }
});
