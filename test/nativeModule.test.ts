import { readFileSync } from 'fs';
import { join } from 'path';
import { adReportEndpoint } from '../src/internal/adReportEndpoint';

/**
 * What the native modules (ios/AdtoModule.swift, AdtoModule.kt) must keep,
 * which `npm test` cannot run: it fakes the native module, and only the
 * example app's builds compile the Swift and Kotlin.
 */
const swift = readFileSync(join(__dirname, '..', 'ios', 'AdtoModule.swift'), 'utf8');
const definition = (name: string) => {
  const start = swift.indexOf(`AsyncFunction("${name}")`);
  if (start < 0) throw new Error(`AdtoModule.swift defines no ${name}`);
  const next = swift.indexOf('AsyncFunction(', start + 1);
  return swift.slice(start, next < 0 ? undefined : next);
};

const kotlin = readFileSync(join(__dirname, '..', 'android/src/main/java/app/adto/reactnative/AdtoModule.kt'), 'utf8');

describe('the Android module', () => {
  // Locale.getDefault() is the process's locale, which an app can set to
  // anything; the configuration holds the language the person chose.
  it("reports the language of the app's configuration", () => {
    expect(kotlin).toContain('(appContext.currentActivity ?: context).resources.configuration.locales[0]?.toLanguageTag()');
    expect(kotlin).not.toContain('Locale.getDefault()');
  });

  // A write over the file itself can be cut short, and a cut or empty state
  // file loses the consent choice in it. A rename that fails fails the write.
  it('replaces a state file by renaming only', () => {
    const start = kotlin.indexOf('private fun writeState(');
    expect(start).toBeGreaterThan(0);
    const write = kotlin.slice(start, kotlin.indexOf('// ----', start));
    expect(write).toContain('tmp.renameTo(target)');
    expect(write).not.toContain('target.writeText');
  });
});

describe('the iOS module', () => {
  // Locale.current is the language the app resolved to: English for an Arabic
  // phone in an app without Arabic. The browser sends the phone's first one.
  it("reports the phone's first language", () => {
    expect(swift).toContain('"locale": Locale.preferredLanguages.first ?? ""');
    expect(swift).not.toContain('Locale.current');
  });

  // A strict decode throws for a write that ended inside a multibyte
  // character, which hides the choice the file still shows.
  it('decodes a state file leniently', () => {
    const read = definition('readState');
    expect(read).toContain('String(decoding: try Data(contentsOf: url), as: UTF8.self)');
    expect(read).not.toContain('encoding: .utf8');
  });

  // The SDK asks for them by this name; without it the install says nothing.
  it("reads where Apple's ad reports go", () => {
    expect(definition('getAdReportEndpoints')).toContain('AdtoDevice.adReportEndpoints()');
  });

  // The config plugin leaves a number or a list as another address, so the
  // SDK does not call that key missing.
  it("keeps a key for Apple's ad reports whose value is no text, as another address", () => {
    const device = readFileSync(join(__dirname, '..', 'ios/Shared/AdtoDevice.swift'), 'utf8');
    expect(device).toContain('.mapValues { $0 as? String ?? "not a text" }');
    expect(adReportEndpoint({ AttributionCopyEndpoint: 'not a text' })).toBe('other');
  });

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
