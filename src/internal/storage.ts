import { hasNativeModule, native } from './native';

/**
 * The SDK's files, in its backup-excluded directory (Android
 * `noBackupFilesDir`, iOS Application Support marked
 * NSURLIsExcludedFromBackupKey), through the native module. A restored
 * backup must never carry a "tracked" install sentinel or another install's
 * customer id onto a fresh install. Best effort: a failed write leaves the
 * in-memory state in charge for this process.
 */
export type StateFiles = {
  read(name: string): Promise<string | null>;
  write(name: string, contents: string): Promise<boolean>;
  remove(name: string): Promise<boolean>;
};

export const nativeFiles: StateFiles = {
  read: (name) => native.readState(name),
  write: (name, contents) => native.writeState(name, contents),
  remove: (name) => native.deleteState(name),
};

/** In-memory files for tests (and for a missing native module). */
export function memoryFiles(initial: Record<string, string> = {}): StateFiles & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial));
  return {
    files,
    read: async (name) => files.get(name) ?? null,
    write: async (name, contents) => {
      files.set(name, contents);
      return true;
    },
    remove: async (name) => files.delete(name),
  };
}

/** The native files when the module is there; in-memory ones otherwise (Expo
 *  Go, the web), so a process without it still keeps its state while it runs. */
export function defaultFiles(): StateFiles {
  const memory = memoryFiles();
  const pick = () => (hasNativeModule() ? nativeFiles : memory);
  return {
    read: (name) => pick().read(name),
    write: (name, contents) => pick().write(name, contents),
    remove: (name) => pick().remove(name),
  };
}
