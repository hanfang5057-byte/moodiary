import '../zod-config.js';
import { z } from 'zod';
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

// In DevTools wx storage can roll back on immediate exit, even after setStorageSync.
const name = (account: string) => 'little-days.pending-permission.' + encodeURIComponent(account);
const path = (account: string) => wx.env.USER_DATA_PATH + '/' + name(account);

export function matchesPermission(
  left: PermissionRequest | null,
  right: PermissionRequest,
): boolean {
  return left?.expectedRevision === right.expectedRevision && left.enabled === right.enabled;
}

export const wxPermissionStore: PermissionStore = {
  read(account) {
    try {
      const fs = wx.getFileSystemManager();
      if (!fs.readdirSync(wx.env.USER_DATA_PATH).includes(name(account))) return ok(null);
      const raw: unknown = JSON.parse(z.string().parse(fs.readFileSync(path(account), 'utf8')));
      const parsed = permissionRequestSchema.safeParse(raw);
      return parsed.success ? ok(parsed.data) : err('UNAVAILABLE');
    } catch {
      return err('UNAVAILABLE');
    }
  },
  save(account, request) {
    try {
      wx.getFileSystemManager().writeFileSync(path(account), JSON.stringify(request), 'utf8');
      const stored = this.read(account);
      return stored.ok && matchesPermission(stored.value, request);
    } catch {
      return false;
    }
  },
  clear(account, request) {
    const stored = this.read(account);
    if (stored.ok && matchesPermission(stored.value, request)) {
      try {
        wx.getFileSystemManager().unlinkSync(path(account));
      } catch {
        // A later account read can discard the same superseded revision.
      }
    }
  },
};
