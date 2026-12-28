import type { ErrorCode } from '../../../shared/errors.js';
import type { PermissionRequest, PermissionResponse } from '../../../shared/contracts/identity.js';
import { type Result } from '../../../shared/result.js';
import type { Principal } from '../identity/index.js';
import type { ConsentDeps } from './ports.js';

export function setPermission(
  deps: ConsentDeps,
  principal: Pick<Principal, 'accountKey'>,
  input: PermissionRequest,
): Promise<Result<PermissionResponse, ErrorCode>> {
  return deps.store.setPermission({
    accountKey: principal.accountKey,
    enabled: input.enabled,
    expectedRevision: input.expectedRevision,
  });
}
