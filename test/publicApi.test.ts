import * as fs from 'fs';
import * as path from 'path';
import * as api from '../src/index';
import { AdtoSdk } from '../src/Adto';
import { SDK_VERSION } from '../src/version';

/**
 * The public-API tripwire (like flutter_adto's test/public_api_test.dart):
 * the exported names and the SDK's public methods, exactly. Pre-release,
 * change this file freely with the API; after the first npm release a change
 * here is a breaking change and needs a major version.
 */
describe('the public API', () => {
  it('exports exactly these values', () => {
    expect(Object.keys(api).sort()).toEqual(
      ['Adto', 'AdtoError', 'AdtoPasteButton', 'AdtoSdk', 'SDK_VERSION', 'default', 'isResolved'].sort(),
    );
    expect(api.default).toBe(api.Adto);
  });

  it('AdtoSdk has exactly these public members', () => {
    const members = Object.getOwnPropertyNames(AdtoSdk.prototype)
      .filter((n) => n !== 'constructor')
      .filter((n) => {
        const d = Object.getOwnPropertyDescriptor(AdtoSdk.prototype, n)!;
        return typeof d.value === 'function' || d.get != null;
      });
    // TypeScript privates are visible at runtime; the public ones are listed here.
    const publicMembers = [
      'initialize',
      'dispose',
      'onLinkClick',
      'onAppInstalled',
      'currentAppInstall',
      'getInitialLink',
      'handleUrl',
      'createLink',
      'createReferralLink',
      'updateLink',
      'getLinks',
      'getLink',
      'deleteLink',
      'createTempLink',
      'updateTempLink',
      'getTempLink',
      'deleteTempLink',
      'resolveLink',
      'diagnostics',
      'handlePastedUrl',
      'willShowPasteboardPrompt',
      'identify',
      'trackConversion',
      'trackEvent',
      'trackScreenView',
      'trackNavigation',
      'flush',
      'logout',
      'setEnabled',
      'isEnabled',
      'getAttributionData',
    ];
    for (const m of publicMembers) expect(members).toContain(m);
    // Every other prototype member is one of the class's private helpers:
    // a new public method must be added to the list above.
    const source = fs.readFileSync(path.join(__dirname, '../src/Adto.ts'), 'utf8');
    for (const m of members.filter((n) => !publicMembers.includes(n))) {
      expect(source).toMatch(new RegExp(`\\bprivate (?:async |static |get )?${m}\\b`));
    }
  });

  it("the version is package.json's", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
    expect(SDK_VERSION).toBe(pkg.version);
    const gradle = fs.readFileSync(path.join(__dirname, '../android/build.gradle'), 'utf8');
    expect(gradle).toContain(`version = '${pkg.version}'`);
    expect(gradle).toContain(`versionName "${pkg.version}"`);
  });
});
