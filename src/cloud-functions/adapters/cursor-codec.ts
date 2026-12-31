import { createHmac, timingSafeEqual } from 'node:crypto';
import { cursorPayloadSchema } from '../modules/reading/index.js';
import type { CursorCodec, CursorPayload } from '../modules/reading/index.js';
import { err, ok } from '../../shared/result.js';

const SIGNATURE_HEX_LENGTH = 64;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;

export function createCursorCodec(secret: string): CursorCodec {
  const mac = (value: string): string => createHmac('sha256', secret).update(value).digest('hex');

  return {
    filterHash: (value) =>
      createHmac('sha256', secret).update('filter\u0000').update(value).digest('hex'),
    sign(payload: CursorPayload): string {
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      return `${encoded}.${mac(encoded)}`;
    },
    verify(token: string) {
      if (
        token.length <= SIGNATURE_HEX_LENGTH + 1 ||
        token.charAt(token.length - SIGNATURE_HEX_LENGTH - 1) !== '.'
      ) {
        return err('CURSOR_STALE');
      }
      const encoded = token.slice(0, -(SIGNATURE_HEX_LENGTH + 1));
      const signatureHex = token.slice(-SIGNATURE_HEX_LENGTH);
      if (!SIGNATURE_PATTERN.test(signatureHex)) {
        return err('CURSOR_STALE');
      }
      const actual = Buffer.from(signatureHex, 'hex');
      const expected = Buffer.from(mac(encoded), 'hex');
      if (!timingSafeEqual(actual, expected)) {
        return err('CURSOR_STALE');
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      } catch {
        return err('CURSOR_STALE');
      }
      const payload = cursorPayloadSchema.safeParse(parsed);
      if (!payload.success) {
        return err('CURSOR_STALE');
      }
      return ok(payload.data);
    },
  };
}
