import type { ErrorCode } from '../../../shared/errors.js';
import type { PermissionRequest, PermissionResponse } from '../../../shared/contracts/identity.js';
import { err, ok, type Result } from '../../../shared/result.js';
import type { Principal } from '../identity/index.js';
import type { ConsentDeps } from './ports.js';

export async function setPermission(
  deps: ConsentDeps,
  principal: Pick<Principal, 'accountKey'>,
  input: PermissionRequest,
): Promise<Result<PermissionResponse, ErrorCode>> {
  const confirmed = await deps.confirmations.verify({
    accountKey: principal.accountKey,
    enabled: input.enabled,
    expectedRevision: input.expectedRevision,
    confirmation: input.confirmation,
  });
  if (!confirmed.ok) {
    return err(confirmed.error);
  }
  if (!confirmed.value) {
    return err('FORBIDDEN');
  }
  const updated = await deps.store.setPermission({
    accountKey: principal.accountKey,
    enabled: input.enabled,
    expectedRevision: input.expectedRevision,
    confirmationHash: deps.digest.sha256(input.confirmation),
  });
  if (!updated.ok) {
    return err(updated.error);
  }
  return ok({
    writeEnabled: updated.value.writeEnabled,
    revision: updated.value.revision,
  });
}
