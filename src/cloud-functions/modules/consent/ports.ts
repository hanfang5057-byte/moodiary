import type { PermissionRequest, PermissionResponse } from '../../../shared/contracts/identity.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';

export interface SetPermissionRecord extends PermissionRequest {
  readonly accountKey: string;
}

export interface PermissionStore {
  setPermission(input: SetPermissionRecord): Promise<Result<PermissionResponse, ErrorCode>>;
}

export interface ConsentDeps {
  readonly store: PermissionStore;
}
