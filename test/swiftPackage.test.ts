import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import * as path from 'path';

/**
 * New Expo SDK 59 apps build iOS with Swift Package Manager. Expo's plugin for it
 * refuses a module whose podspec links a framework, unless the package ships a
 * Package.swift. CocoaPods keeps reading ios/Adto.podspec, so the two must say the same.
 */
const root = path.join(__dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
/** Every quoted string in the first match of `pattern`, sorted. */
const quoted = (text: string, pattern: RegExp) =>
  [...(text.match(pattern)?.[0] ?? '').matchAll(/["']([^"']+)["']/g)].map((m) => m[1]).sort();

describe('the Swift package', () => {
  it('is in the npm package, with every file it names', () => {
    const [pack] = JSON.parse(
      execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    ) as [{ files: { path: string }[] }];
    const files = pack.files.map((f) => f.path);
    expect(files).toEqual(
      expect.arrayContaining(['Package.swift', 'ios/Adto.podspec', 'ios/AdtoModule.swift', 'ios/PrivacyInfo.xcprivacy']),
    );
  });

  it('builds the product Expo looks for: the pod name', () => {
    const pod = quoted(read('ios/Adto.podspec'), /s\.name\s*=.*/);
    expect(pod).toEqual(['Adto']);
    expect(quoted(read('Package.swift'), /\.library\(name: "[^"]+"/)).toEqual(pod);
  });

  it('links the frameworks the podspec links', () => {
    const podspec = quoted(read('ios/Adto.podspec'), /s\.weak_frameworks\s*=.*/);
    expect(podspec).toEqual(['AdServices']);
    expect(read('ios/Adto.podspec')).not.toMatch(/^\s*s\.(?:ios\.)?(?:frameworks|libraries)\b/m);
    expect(quoted(read('Package.swift'), /linkerSettings: \[[^\]]*\]/)).toEqual(podspec);
  });

  it('carries the privacy manifest under its own name', () => {
    expect(quoted(read('ios/Adto.podspec'), /=> \[[^\]]*\]/)).toEqual(['PrivacyInfo.xcprivacy']);
    // .copy keeps the name Apple looks for; .process may change the file.
    expect(read('Package.swift')).toContain('resources: [.copy("PrivacyInfo.xcprivacy")]');
  });

  it('has the same lowest iOS version as the podspec', () => {
    const podspec = quoted(read('ios/Adto.podspec'), /=> '[\d.]+'/);
    expect(podspec).toEqual(['16.4']);
    expect(quoted(read('Package.swift'), /\.iOS\("[^"]+"\)/)).toEqual(podspec);
  });
});
