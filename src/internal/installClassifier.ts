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

/**
 * Whether the iOS app itself is new on this phone, for what only a new
 * install may do by default. Stricter than classifyInstallState: true only
 * when the phone shows it. The build must not be newer than the app's folders
 * by more than the buffer, and a missing date of the build or Library is no
 * evidence. Documents can be the older of the two folders, as on a phone that
 * was restored from a backup; without its date the others decide. A reinstall
 * is new too, but not an update that came after one.
 */
export function isNewIosInstall(
  dates: {
    executableCtime: number | null;
    libraryCtime: number | null;
    documentsCtime?: number | null;
  } | null,
): boolean {
  if (dates?.executableCtime == null || dates.libraryCtime == null) return false;
  const earliest = Math.min(dates.libraryCtime, dates.documentsCtime ?? dates.libraryCtime);
  return dates.executableCtime - earliest <= BUFFER_MS;
}
