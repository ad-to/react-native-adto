/**
 * Cases this SDK is known not to follow yet, and where that is in the code.
 * Flutter is the reference. The case still runs: it must fail as `fails`
 * says, so an entry whose difference is gone, or has changed, fails the test.
 */
export type KnownDifference = {
  id: string;
  /** How the failure begins, the same on every platform of the case. */
  fails: string;
  why: string;
  code: string;
};

export const knownDifferences: KnownDifference[] = [];
