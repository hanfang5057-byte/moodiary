import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';
import type { Clock, SessionScope } from '../../ports.js';

export interface WeChatIdentity {
  exchangeCode(code: string): Promise<Result<string, ErrorCode>>;
}

export interface CallProofVerifier {
  verify(input: {
    readonly purpose: SessionScope;
    readonly proof: string;
    readonly code: string;
  }): Promise<Result<boolean, ErrorCode>>;
}

export interface TokenCodec {
  issue(): { readonly token: string; readonly tokenHash: string };
  tokenHash(token: string): string;
  loginCodeHash(appId: string, code: string): string;
}

export interface CreateSessionRecord {
  readonly appId: string;
  readonly openid: string;
  readonly codeHash: string;
  readonly tokenHash: string;
  readonly scope: SessionScope;
  readonly expiresAtIso: string;
}

export interface AccountSession {
  readonly accountKey: string;
  readonly zone: string;
  readonly writeEnabled: boolean;
  readonly revision: number;
}

export interface StoredSession {
  readonly accountKey: string;
  readonly zone: string;
  readonly writeEnabled: boolean;
  readonly revision: number;
  readonly scope: SessionScope;
  readonly issuedRevision: number;
  readonly expiresAtMs: number;
}

export interface AccountSummary {
  readonly accountKey: string;
  readonly zone: string;
  readonly displayName: string | null;
  readonly writeEnabled: boolean;
  readonly revision: number;
  readonly dayCount: number;
  readonly latestDay: string | null;
}

export interface IdentityStore {
  create(input: CreateSessionRecord): Promise<Result<AccountSession, ErrorCode>>;
  lookup(tokenHash: string): Promise<Result<StoredSession | null, ErrorCode>>;
  summary(accountKey: string): Promise<Result<AccountSummary, ErrorCode>>;
}

export interface Principal {
  readonly accountKey: string;
  readonly zone: string;
  readonly writeEnabled: boolean;
  readonly revision: number;
  readonly scope: SessionScope;
  readonly issuedRevision: number;
}

export interface IdentityDeps {
  readonly appId: string;
  readonly wechat: WeChatIdentity;
  readonly proofs: CallProofVerifier;
  readonly tokens: TokenCodec;
  readonly sessions: IdentityStore;
  readonly clock: Clock;
}
