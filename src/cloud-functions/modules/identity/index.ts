export {
  SESSION_TTL_MS,
  authenticate,
  createSession,
  readAccountSummary,
  readBearerToken,
  withReader,
  withScope,
  withWriter,
} from './service.js';
export type {
  AccountSession,
  AccountSummary,
  CallProofVerifier,
  CreateSessionRecord,
  IdentityDeps,
  IdentityStore,
  Principal,
  StoredSession,
  TokenCodec,
  WeChatIdentity,
} from './ports.js';
export type { AuthDeps } from './service.js';
