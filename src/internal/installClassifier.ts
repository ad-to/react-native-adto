/**
 * Client-side install classification: `install` | `reinstall` | `update`,
 * sent as `install_state`. An existing user who updates to the first build
 * with the SDK produces a first-launch registration; without this label the
 * server would fingerprint-match it against the orphan click pool. Branch
 * classifies the same way (24 h buffer, the Keychain first-install date on
 * iOS) and the server never fingerprint-matches an `update`. Every
 * timestamp is epoch milliseconds, null = unknown.
 */
const BUFFER_MS = 24 * 60 * 60 * 1000;

export function classifyInstallState(input: {
  isAndroid: boolean;
  firstInstallTs?: number | null;
  lastUpdateTs?: number | null;
  keychainFirstInstallTs?: number | null;
  documentsCtimeTs?: number | null;
  executableCtimeTs?: number | null;
  libraryCtimeTs?: number | null;
}): 'install' | 'reinstall' | 'update' | null {
  const { firstInstallTs, lastUpdateTs, keychainFirstInstallTs, documentsCtimeTs, executableCtimeTs, libraryCtimeTs } = input;
  if (input.isAndroid) {
    // PackageManager: firstInstallTime == lastUpdateTime on a fresh install.
    // Android cannot tell a reinstall client-side (the server does, by device id).
    if (firstInstallTs == null || lastUpdateTs == null) return null;
    return lastUpdateTs - firstInstallTs > BUFFER_MS ? 'update' : 'install';
  }
  // iOS: a Keychain first-install date older than this container by more
  // than the buffer is a reinstall; a binary newer than the container by
  // more than the buffer is an update; else a fresh install.
  if (keychainFirstInstallTs != null && documentsCtimeTs != null && documentsCtimeTs - keychainFirstInstallTs > BUFFER_MS) {
    return 'reinstall';
  }
  if (executableCtimeTs != null && libraryCtimeTs != null) {
    return executableCtimeTs - libraryCtimeTs > BUFFER_MS ? 'update' : 'install';
  }
  if (documentsCtimeTs != null || libraryCtimeTs != null) return 'install';
  return null;
}
