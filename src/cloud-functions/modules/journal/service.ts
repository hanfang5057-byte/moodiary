import type { AppendEntryRequest, AppendEntryResponse } from '../../../shared/contracts/journal.js';
import type { ErrorCode } from '../../../shared/errors.js';
import { todayInZone } from '../../../shared/datetime.js';
import { err, type Result } from '../../../shared/result.js';
import type { Principal } from '../identity/index.js';
import type { JournalDeps } from './ports.js';

export async function appendEntry(
  deps: JournalDeps,
  principal: Principal,
  operationKey: string,
  input: AppendEntryRequest,
): Promise<Result<AppendEntryResponse, ErrorCode>> {
  if (principal.scope !== 'writer') {
    return err('FORBIDDEN');
  }
  if (!principal.writeEnabled) {
    return err('WRITE_DISABLED');
  }
  if (principal.issuedRevision !== principal.revision) {
    return err('FORBIDDEN');
  }
  if (input.day > todayInZone(deps.clock.nowMs(), principal.zone)) {
    return err('INVALID_INPUT');
  }
  const requestDigest = deps.digest.sha256(
    JSON.stringify([input.day, input.time, input.text, input.mediaIds]),
  );
  const recordedAt = deps.clock.toUtcIso(deps.clock.nowMs());
  return deps.store.append({
    accountKey: principal.accountKey,
    sessionRevision: principal.issuedRevision,
    operationKey,
    requestDigest,
    day: input.day,
    time: input.time,
    text: input.text,
    mediaIds: input.mediaIds,
    recordedAt,
  });
}
