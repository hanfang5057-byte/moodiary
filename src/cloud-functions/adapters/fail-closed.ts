import { ok } from '../../shared/result.js';
import type { ConfirmationVerifier } from '../modules/consent/index.js';
import type { CallProofVerifier } from '../modules/identity/index.js';

export const unverifiedProofVerifier: CallProofVerifier = {
  verify: () => Promise.resolve(ok(false)),
};

export const unverifiedConfirmationVerifier: ConfirmationVerifier = {
  verify: () => Promise.resolve(ok(false)),
};
