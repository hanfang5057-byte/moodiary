import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';
import type { Digest } from '../../ports.js';

export interface SetPermissionRecord {
  readonly accountKey: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
  readonly confirmationHash: string;
}

export interface PermissionStore {
  setPermission(
    input: SetPermissionRecord,
  ): Promise<Result<{ readonly writeEnabled: boolean; readonly revision: number }, ErrorCode>>;
}

export interface ConfirmationVerifier {
  verify(input: {
    readonly accountKey: string;
    readonly enabled: boolean;
    readonly expectedRevision: number;
    readonly confirmation: string;
  }): Promise<Result<boolean, ErrorCode>>;
}

export interface ConsentDeps {
  readonly store: PermissionStore;
  readonly confirmations: ConfirmationVerifier;
  readonly digest: Digest;
}
