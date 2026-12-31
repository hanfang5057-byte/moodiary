import type { AppendEntryRequest, AppendEntryResponse } from '../../../shared/contracts/journal.js';
import type { ErrorCode } from '../../../shared/errors.js';
import { DEFAULT_TIME_ZONE, todayInZone } from '../../../shared/datetime.js';
import { err, type Result } from '../../../shared/result.js';
import type { Principal } from '../identity/index.js';
import type { JournalDeps } from './ports.js';

export async function appendEntry(
  deps: JournalDeps,
  principal: Principal,
  operationKey: string,
  input: AppendEntryRequest,
): Promise<Result<AppendEntryResponse, ErrorCode>> {
  const now = deps.clock.nowMs();
  const today = todayInZone(now, DEFAULT_TIME_ZONE);
  const day = input.day ?? today;
  if (day > today) {
    return err('INVALID_INPUT');
  }
  // Hash the original intent so a retry after midnight can replay its receipt.
  const requestDigest = deps.digest.sha256(
    JSON.stringify([input.day, input.time, input.text, input.mediaIds]),
  );
  const recordedAt = deps.clock.toUtcIso(now);
  return deps.store.append({
    accountKey: principal.accountKey,
    operationKey,
    requestDigest,
    day,
    time:
      input.time ??
      new Intl.DateTimeFormat('en-GB', {
        timeZone: DEFAULT_TIME_ZONE,
        hourCycle: 'h23',
        hour: '2-digit',
        minute: '2-digit',
      }).format(now),
    text: input.text,
    mediaIds: input.mediaIds,
    recordedAt,
  });
}
