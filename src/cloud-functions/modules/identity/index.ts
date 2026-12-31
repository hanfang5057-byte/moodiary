export {
  SESSION_TTL_MS,
  authenticate,
  createSession,
  readAccountSummary,
  readBearerToken,
  withSession,
} from './service.js';
export type {
  AccountSession,
  AccountSummary,
  CreateSessionRecord,
  IdentityDeps,
  IdentityStore,
  Principal,
  StoredSession,
  TokenCodec,
  WeChatIdentity,
} from './ports.js';
export type { AuthDeps } from './service.js';
