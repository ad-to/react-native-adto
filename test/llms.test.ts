import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import * as path from 'path';

/** llms.txt is generated from the API reference and the URL cases; it must be current. */
it('llms.txt is current (node tool/gen_llms.mjs)', () => {
  expect(() => execFileSync('node', [path.join(__dirname, '../tool/gen_llms.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
});

/** A yes over an unreadable choice takes calls as soon as the queue is
 *  cleared, before it resolves: the docs promise no more than that. */
it.each(['README.md', 'CHANGELOG.md', 'doc/api-reference.md', 'llms.txt', 'src/Adto.ts'])(
  '%s says calls are ignored until the queue cleanup succeeds',
  (file) => {
    const text = readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\n\s*(\*\s*)?/g, ' ');
    expect(text).toMatch(/ignored until the queue cleanup succeeds/i);
    expect(text).not.toMatch(/made before (it|enable) resolves/i);
  },
);
