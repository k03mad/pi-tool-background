import {copyFile} from 'node:fs/promises';
import path from 'node:path';

export default [
  {
    cols: 96,
    rows: 29,
    marker: 'api/permissions.test.ts',
    setup: ({home}: {home: string}): Promise<void> =>
      copyFile(path.join(import.meta.dirname, 'tests.txt'), path.join(home, 'tests.txt')),
  },
];
