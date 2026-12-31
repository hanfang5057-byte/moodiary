export interface Clock {
  nowMs(): number;
  toUtcIso(ms: number): string;
}

export interface Digest {
  sha256(value: string): string;
  sha256Bytes(value: Uint8Array): string;
}
