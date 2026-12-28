import { expect, it } from 'vite-plus/test';
import { ok } from '../../shared/result.js';
import { unverifiedConfirmationVerifier, unverifiedProofVerifier } from './fail-closed.js';

it('keeps production proof and confirmation gates closed', async () => {
  expect(
    await unverifiedProofVerifier.verify({
      purpose: 'reader',
      proof: 'claim',
      code: 'code',
    }),
  ).toStrictEqual(ok(false));
  expect(
    await unverifiedConfirmationVerifier.verify({
      accountKey: 'acc_sample',
      enabled: true,
      expectedRevision: 0,
      confirmation: 'claim',
    }),
  ).toStrictEqual(ok(false));
});
