import '../zod-config.js';
import {
  permissionRequestSchema,
  type PermissionRequest,
} from '../../shared/contracts/identity.js';
import { err, ok, type Result } from '../../shared/result.js';

export interface PermissionStore {
  read(account: string): Result<PermissionRequest | null, 'UNAVAILABLE'>;
  save(account: string, request: PermissionRequest): boolean;
  clear(account: string, request: PermissionRequest): void;
}

const key = (account: string) => 'little-days.pending-permission.' + account;

export function matchesPermission(
  left: PermissionRequest | null,
  right: PermissionRequest,
): boolean {
  return left?.expectedRevision === right.expectedRevision && left.enabled === right.enabled;
}

export const wxPermissionStore: PermissionStore = {
  read(account) {
    try {
      const raw: unknown = wx.getStorageSync(key(account));
      if (raw === '' || raw === undefined) return ok(null);
      const parsed = permissionRequestSchema.safeParse(raw);
      return parsed.success ? ok(parsed.data) : err('UNAVAILABLE');
    } catch {
      return err('UNAVAILABLE');
    }
  },
  save(account, request) {
    try {
      wx.setStorageSync(key(account), { ...request });
      return true;
    } catch {
      return false;
    }
  },
  clear(account, request) {
    const stored = this.read(account);
    if (stored.ok && matchesPermission(stored.value, request)) {
      try {
        wx.removeStorageSync(key(account));
      } catch {
        // A later account read can discard the same superseded revision.
      }
    }
  },
};
