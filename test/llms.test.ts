import { execFileSync } from 'child_process';
import * as path from 'path';

/** llms.txt is generated from the API reference and the URL cases; it must be current. */
it('llms.txt is current (node tool/gen_llms.mjs)', () => {
  expect(() => execFileSync('node', [path.join(__dirname, '../tool/gen_llms.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
});
