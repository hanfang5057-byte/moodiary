import type { Media } from '../../../shared/contracts/media.js';
import type { ErrorCode } from '../../../shared/errors.js';
import type { Result } from '../../../shared/result.js';
import type { Clock, Digest } from '../../ports.js';

export interface MediaUploadRecord {
  readonly accountKey: string;
  readonly uploadKey: string;
  readonly operationKey: string;
  readonly requestDigest: string;
  readonly mediaId: string;
  readonly objectKey: string;
  readonly media: Media;
  readonly expiresAt: string;
  readonly now: string;
}

export type UploadLookup =
  | { readonly state: 'none' }
  | { readonly state: 'existing'; readonly media: Media };

export interface MediaFileTarget {
  readonly objectKey: string;
  readonly mime: string;
  readonly bytes: number;
  readonly hasThumb: boolean;
}

export interface MediaStore {
  cleanupExpired(input: {
    readonly accountKey: string;
    readonly now: string;
  }): Promise<Result<{ readonly objectKeys: readonly string[] }, ErrorCode>>;
  stageObject(input: {
    readonly accountKey: string;
    readonly objectKey: string;
    readonly expiresAt: string;
  }): Promise<Result<void, ErrorCode>>;
  markObjectDeleting(input: {
    readonly accountKey: string;
    readonly objectKey: string;
    readonly now: string;
  }): Promise<Result<void, ErrorCode>>;
  acknowledgeCleanup(input: {
    readonly accountKey: string;
    readonly objectKey: string;
  }): Promise<Result<void, ErrorCode>>;
  lookupUpload(input: {
    readonly accountKey: string;
    readonly uploadKey: string;
    readonly requestDigest: string;
    readonly now: string;
  }): Promise<Result<UploadLookup, ErrorCode>>;
  commitUpload(
    input: MediaUploadRecord,
  ): Promise<Result<{ readonly media: Media; readonly created: boolean }, ErrorCode>>;
  readFile(input: {
    readonly accountKey: string;
    readonly mediaId: string;
  }): Promise<Result<MediaFileTarget, ErrorCode>>;
}

export interface ObjectStore {
  put(key: string, bytes: Uint8Array): Promise<Result<void, ErrorCode>>;
  get(key: string): Promise<Result<Uint8Array | null, ErrorCode>>;
  delete(key: string): Promise<Result<void, ErrorCode>>;
}

export interface IdGenerator {
  newId(): string;
}

export interface MediaDeps {
  readonly store: MediaStore;
  readonly objects: ObjectStore;
  readonly clock: Clock;
  readonly digest: Digest;
  readonly ids: IdGenerator;
}
