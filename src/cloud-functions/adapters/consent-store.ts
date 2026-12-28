import { permissionResponseSchema } from '../../shared/contracts/identity.js';
import type { PermissionStore } from '../modules/consent/index.js';
import { decodeRpc, type DataApi } from './data-api.js';

export function createConsentStore(api: DataApi): PermissionStore {
  return {
    async setPermission(input) {
      const result = await api.rpc('p1_permission_set', {
        p_account_id: input.accountKey,
        p_enabled: input.enabled,
        p_expected_revision: input.expectedRevision,
      });
      return decodeRpc(result, permissionResponseSchema);
    },
  };
}
