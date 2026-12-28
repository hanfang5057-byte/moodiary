import { z } from 'zod';
import { err, ok } from '../../shared/result.js';
import type {
  AccountSession,
  AccountSummary,
  IdentityStore,
  StoredSession,
} from '../modules/identity/index.js';
import { decodeRpc, type DataApi } from './data-api.js';

const accountSessionSchema = z.strictObject({
  accountKey: z.string().min(1),
  zone: z.string().min(1),
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
});

const storedSessionSchema = z.strictObject({
  accountKey: z.string().min(1),
  zone: z.string().min(1),
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  scope: z.enum(['reader', 'writer']),
  issuedRevision: z.number().int().nonnegative(),
  expiresAtMs: z.number().int().nonnegative(),
});

const accountSummarySchema = z.strictObject({
  accountKey: z.string().min(1),
  zone: z.string().min(1),
  displayName: z.string().nullable(),
  writeEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  dayCount: z.number().int().nonnegative(),
  latestDay: z.string().nullable(),
});

export function createIdentityStore(api: DataApi): IdentityStore {
  return {
    async create(input) {
      const result = await api.rpc('p1_session_create', {
        p_app_id: input.appId,
        p_openid: input.openid,
        p_code_hash: input.codeHash,
        p_token_hash: input.tokenHash,
        p_scope: input.scope,
        p_expires_at: input.expiresAtIso,
      });
      const decoded = decodeRpc(result, accountSessionSchema);
      if (!decoded.ok) {
        return err(decoded.error);
      }
      const value: AccountSession = decoded.value;
      return ok(value);
    },
    async lookup(tokenHash) {
      const result = await api.rpc('p1_session_lookup', { p_token_hash: tokenHash });
      const decoded = decodeRpc(result, storedSessionSchema.nullable());
      if (!decoded.ok) {
        return err(decoded.error);
      }
      const value: StoredSession | null = decoded.value;
      return ok(value);
    },
    async summary(accountKey) {
      const result = await api.rpc('p1_account_summary', { p_account_id: accountKey });
      const decoded = decodeRpc(result, accountSummarySchema.nullable());
      if (!decoded.ok) {
        return err(decoded.error);
      }
      if (decoded.value === null) {
        return err('SESSION_EXPIRED');
      }
      const value: AccountSummary = decoded.value;
      return ok(value);
    },
  };
}
