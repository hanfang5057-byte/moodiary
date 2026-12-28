import { z } from 'zod';
import { err, ok, type Result } from '../shared/result.js';
import type { ErrorCode } from '../shared/errors.js';
import type {
  AccountResponse,
  PermissionRequest,
  PermissionResponse,
  SessionRequest,
  SessionResponse,
} from '../shared/contracts/identity.js';
import type { AppendEntryRequest, AppendEntryResponse } from '../shared/contracts/journal.js';
import type {
  DayChangesRequest,
  DayChangesResponse,
  DayReadRequest,
  DayReadResponse,
  MonthRequest,
  MonthResponse,
  SearchRequest,
  SearchResponse,
} from '../shared/contracts/reading.js';
import {
  createSession,
  readAccountSummary,
  withReader,
  withWriter,
  type AuthDeps,
  type IdentityDeps,
} from './modules/identity/index.js';
import { setPermission, type ConsentDeps } from './modules/consent/index.js';
import { appendEntry, type JournalDeps } from './modules/journal/index.js';
import {
  readDay,
  readDayChanges,
  readMonth,
  searchEntries,
  type ReadingDeps,
} from './modules/reading/index.js';
import { systemClock } from './adapters/clock.js';
import { createTokenCodec, sha256Digest } from './adapters/crypto.js';
import { createCursorCodec } from './adapters/cursor-codec.js';
import { createDataApi } from './adapters/data-api.js';
import { unverifiedConfirmationVerifier, unverifiedProofVerifier } from './adapters/fail-closed.js';
import { createConsentStore } from './adapters/consent-store.js';
import { createIdentityStore } from './adapters/identity-store.js';
import { createJournalStore } from './adapters/journal-store.js';
import { createReadingStore } from './adapters/reading-store.js';
import { createWeChatIdentity } from './adapters/wechat.js';

export interface P1Runtime {
  readonly createSession: (input: SessionRequest) => Promise<Result<SessionResponse, ErrorCode>>;
  readonly readAccount: (
    authorization: string | null,
  ) => Promise<Result<AccountResponse, ErrorCode>>;
  readonly setPermission: (
    authorization: string | null,
    input: PermissionRequest,
  ) => Promise<Result<PermissionResponse, ErrorCode>>;
  readonly appendEntry: (
    authorization: string | null,
    operationKey: string,
    input: AppendEntryRequest,
  ) => Promise<Result<AppendEntryResponse, ErrorCode>>;
  readonly readMonth: (
    authorization: string | null,
    input: MonthRequest,
  ) => Promise<Result<MonthResponse, ErrorCode>>;
  readonly readDay: (
    authorization: string | null,
    input: DayReadRequest,
  ) => Promise<Result<DayReadResponse, ErrorCode>>;
  readonly readDayChanges: (
    authorization: string | null,
    input: DayChangesRequest,
  ) => Promise<Result<DayChangesResponse, ErrorCode>>;
  readonly searchEntries: (
    authorization: string | null,
    input: SearchRequest,
  ) => Promise<Result<SearchResponse, ErrorCode>>;
}

const runtimeConfigSchema = z.object({
  WECHAT_APP_ID: z.string().min(1),
  WECHAT_APP_SECRET: z.string().min(1),
  MY_PG_URL: z.string().min(1),
  MY_PG_SECRET_KEY: z.string().min(1),
  P1_CURSOR_SECRET: z.string().min(16),
});

export function createP1Runtime(
  env: Readonly<Record<string, string | undefined>>,
): Result<P1Runtime, ErrorCode> {
  const parsed = runtimeConfigSchema.safeParse(env);
  if (!parsed.success) {
    return err('UNAVAILABLE');
  }
  const config = parsed.data;
  const dataApi = createDataApi({
    baseUrl: config.MY_PG_URL,
    secretKey: config.MY_PG_SECRET_KEY,
  });
  const tokens = createTokenCodec();
  const identityStore = createIdentityStore(dataApi);
  const identityDeps: IdentityDeps = {
    appId: config.WECHAT_APP_ID,
    wechat: createWeChatIdentity({
      appId: config.WECHAT_APP_ID,
      appSecret: config.WECHAT_APP_SECRET,
    }),
    proofs: unverifiedProofVerifier,
    tokens,
    sessions: identityStore,
    clock: systemClock,
  };
  const authDeps: AuthDeps = {
    tokens,
    sessions: identityStore,
    clock: systemClock,
  };
  const consentDeps: ConsentDeps = {
    store: createConsentStore(dataApi),
    confirmations: unverifiedConfirmationVerifier,
    digest: sha256Digest,
  };
  const journalDeps: JournalDeps = {
    store: createJournalStore(dataApi),
    digest: sha256Digest,
    clock: systemClock,
  };
  const readingDeps: ReadingDeps = {
    store: createReadingStore(dataApi),
    cursor: createCursorCodec(config.P1_CURSOR_SECRET),
  };
  return ok({
    createSession: (input) => createSession(identityDeps, input),
    readAccount: (authorization) =>
      withReader(authDeps, authorization, (principal) =>
        readAccountSummary(identityDeps, principal),
      ),
    setPermission: (authorization, input) =>
      withReader(authDeps, authorization, (principal) =>
        setPermission(consentDeps, principal, input),
      ),
    appendEntry: (authorization, operationKey, input) =>
      withWriter(authDeps, authorization, (principal) =>
        appendEntry(journalDeps, principal, operationKey, input),
      ),
    readMonth: (authorization, input) =>
      withReader(authDeps, authorization, (principal) => readMonth(readingDeps, principal, input)),
    readDay: (authorization, input) =>
      withReader(authDeps, authorization, (principal) => readDay(readingDeps, principal, input)),
    readDayChanges: (authorization, input) =>
      withReader(authDeps, authorization, (principal) =>
        readDayChanges(readingDeps, principal, input),
      ),
    searchEntries: (authorization, input) =>
      withReader(authDeps, authorization, (principal) =>
        searchEntries(readingDeps, principal, input),
      ),
  });
}
