import type {Theme} from '@earendil-works/pi-coding-agent';

import {displayId} from '../lib/jobs.ts';
import {clean} from '../lib/logs.ts';

export const ID_PREFIX = 'BG:';

export const jobId = (id: string): string => clean(displayId(id, ID_PREFIX));

export const title = (theme: Theme, value: string): string =>
  theme.fg('toolTitle', theme.bold(value));

export const detail = (
  theme: Theme,
  value: string,
  color: 'muted' | 'warning' | 'error' = 'muted',
): string => theme.fg(color, ` · ${value}`);
