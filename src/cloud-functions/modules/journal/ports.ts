import type { AppendEntryResponse } from '../../../shared/contracts/journal.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';
import type { Clock, Digest } from '../../ports.js';

export interface AppendRecord {
  readonly accountKey: string;
  readonly sessionRevision: number;
  readonly operationKey: string;
  readonly requestDigest: string;
  readonly day: string;
  readonly time: string | null;
  readonly text: string;
  readonly mediaIds: readonly string[];
  readonly recordedAt: string;
}

export interface JournalStore {
  append(input: AppendRecord): Promise<Result<AppendEntryResponse, ErrorCode>>;
}

export interface JournalDeps {
  readonly store: JournalStore;
  readonly digest: Digest;
  readonly clock: Clock;
}
