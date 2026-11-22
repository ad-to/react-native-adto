import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * What the iOS module (ios/AdtoModule.swift) must keep, which `npm test`
 * cannot run: it fakes the native module, and only the example app's build
 * compiles the Swift.
 */
const swift = readFileSync(join(__dirname, '..', 'ios', 'AdtoModule.swift'), 'utf8');
const definition = (name: string) => {
  const start = swift.indexOf(`AsyncFunction("${name}")`);
  if (start < 0) throw new Error(`AdtoModule.swift defines no ${name}`);
  const next = swift.indexOf('AsyncFunction(', start + 1);
  return swift.slice(start, next < 0 ? undefined : next);
};

describe('the iOS module', () => {
  // On iOS 16+ reading another app's pasteboard waits for the user to answer
  // the paste alert, and blocks the thread it runs on. On the main queue that
  // froze the app's UI until the alert was answered; the read runs on a
  // background queue (AdtoDevice.readPasteboardUrl(_:)) and answers later.
  it('reads the pasteboard off the main queue', () => {
    const read = definition('readPasteboardUrl');
    expect(read).not.toContain('.runOnQueue(.main)');
    expect(read).toContain('(promise: Promise)');
    expect(read).toContain('AdtoDevice.readPasteboardUrl {');
  });

  it('keeps the metadata checks that show no alert on the main queue, where UIKit is read', () => {
    for (const name of ['pasteboardHasUrl', 'pasteboardChangeCount', 'clearPasteboard']) {
      expect(definition(name)).toContain('.runOnQueue(.main)');
    }
  });
});
