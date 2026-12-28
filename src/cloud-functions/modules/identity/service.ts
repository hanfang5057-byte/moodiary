import type { ErrorCode } from '../../../shared/errors.js';
import type {
  AccountResponse,
  SessionRequest,
  SessionResponse,
} from '../../../shared/contracts/identity.js';
import { todayInZone } from '../../../shared/datetime.js';
import { MAX_TOKEN_CODE_POINTS } from '../../../shared/limits.js';
import { err, ok, type Result } from '../../../shared/result.js';
import type { Clock, SessionScope } from '../../ports.js';
import type { IdentityDeps, IdentityStore, Principal, StoredSession, TokenCodec } from './ports.js';

export const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export async function createSession(
  deps: IdentityDeps,
  input: SessionRequest,
): Promise<Result<SessionResponse, ErrorCode>> {
  const proven = await deps.proofs.verify({
    purpose: input.mode,
    proof: input.proof,
    code: input.code,
  });
  if (!proven.ok) {
    return err(proven.error);
  }
  if (!proven.value) {
    return err(input.mode === 'writer' ? 'SOURCE_UNVERIFIED' : 'FORBIDDEN');
  }
  const exchanged = await deps.wechat.exchangeCode(input.code);
  if (!exchanged.ok) {
    return err(exchanged.error);
  }
  const issued = deps.tokens.issue();
  const now = deps.clock.nowMs();
  const expiresAtMs = now + SESSION_TTL_MS;
  const created = await deps.sessions.create({
    appId: deps.appId,
    openid: exchanged.value,
    codeHash: deps.tokens.loginCodeHash(deps.appId, input.code),
    tokenHash: issued.tokenHash,
    scope: input.mode,
    expiresAtIso: deps.clock.toUtcIso(expiresAtMs),
  });
  if (!created.ok) {
    return err(created.error);
  }
  return ok({
    token: issued.token,
    expiresAt: deps.clock.toUtcIso(expiresAtMs),
    accountKey: created.value.accountKey,
    zone: created.value.zone,
    today: todayInZone(now, created.value.zone),
    writeEnabled: created.value.writeEnabled,
    revision: created.value.revision,
  });
}

export function readBearerToken(authorization: string | null): string | null {
  if (authorization === null || !authorization.startsWith('Bearer ')) {
    return null;
  }
  const token = authorization.slice('Bearer '.length);
  if (token.length === 0 || token.length > MAX_TOKEN_CODE_POINTS) {
    return null;
  }
  return token;
}

function toPrincipal(session: StoredSession): Principal {
  return {
    accountKey: session.accountKey,
    zone: session.zone,
    writeEnabled: session.writeEnabled,
    revision: session.revision,
    scope: session.scope,
    issuedRevision: session.issuedRevision,
  };
}

export interface AuthDeps {
  readonly tokens: Pick<TokenCodec, 'tokenHash'>;
  readonly sessions: Pick<IdentityStore, 'lookup'>;
  readonly clock: Pick<Clock, 'nowMs'>;
}

export async function authenticate(
  deps: AuthDeps,
  authorization: string | null,
): Promise<Result<Principal, ErrorCode>> {
  const token = readBearerToken(authorization);
  if (token === null) {
    return err('SESSION_EXPIRED');
  }
  const found = await deps.sessions.lookup(deps.tokens.tokenHash(token));
  if (!found.ok) {
    return err(found.error);
  }
  if (found.value === null) {
    return err('SESSION_EXPIRED');
  }
  if (found.value.expiresAtMs <= deps.clock.nowMs()) {
    return err('SESSION_EXPIRED');
  }
  return ok(toPrincipal(found.value));
}

export async function withScope<T>(
  deps: AuthDeps,
  authorization: string | null,
  scope: SessionScope,
  action: (principal: Principal) => Promise<Result<T, ErrorCode>>,
): Promise<Result<T, ErrorCode>> {
  const principal = await authenticate(deps, authorization);
  if (!principal.ok) {
    return err(principal.error);
  }
  if (principal.value.scope !== scope) {
    return err('FORBIDDEN');
  }
  return action(principal.value);
}

export function withReader<T>(
  deps: AuthDeps,
  authorization: string | null,
  action: (principal: Principal) => Promise<Result<T, ErrorCode>>,
): Promise<Result<T, ErrorCode>> {
  return withScope(deps, authorization, 'reader', action);
}

export function withWriter<T>(
  deps: AuthDeps,
  authorization: string | null,
  action: (principal: Principal) => Promise<Result<T, ErrorCode>>,
): Promise<Result<T, ErrorCode>> {
  return withScope(deps, authorization, 'writer', action);
}

export async function readAccountSummary(
  deps: Pick<IdentityDeps, 'sessions' | 'clock'>,
  principal: Principal,
): Promise<Result<AccountResponse, ErrorCode>> {
  const summary = await deps.sessions.summary(principal.accountKey);
  if (!summary.ok) {
    return err(summary.error);
  }
  return ok({
    today: todayInZone(deps.clock.nowMs(), summary.value.zone),
    zone: summary.value.zone,
    displayName: summary.value.displayName,
    dayCount: summary.value.dayCount,
    latestDay: summary.value.latestDay,
    writeEnabled: summary.value.writeEnabled,
    revision: summary.value.revision,
  });
}
