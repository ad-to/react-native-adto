import {
  type BehaviourCase,
  type BehaviourFile,
  CaseFailure,
  checkFile,
  FormatError,
  type Json,
  type Platform,
  platformsOf,
  readBehaviourFile,
} from './format';
import { type KnownDifference, knownDifferences } from './knownDifferences';
import { runCase } from './runner';

/**
 * Runs behaviour-cases.json, the behaviour every AdTo SDK shares (README.md
 * beside it; both synced from flutter_adto), against this SDK.
 */
const file = readBehaviourFile();
const native = file.cases.filter((c) => c.native_only != null);

/** Runs [c]; with a [known] difference it must fail, and as that one says. */
async function runAsListed(f: BehaviourFile, c: BehaviourCase, platform: Platform, known?: KnownDifference): Promise<void> {
  if (!known) return runCase(f, c, platform);
  const failure = await runCase(f, c, platform).then(
    () => null,
    (e: unknown) => e,
  );
  if (failure === null) throw new CaseFailure(`${c.id} no longer fails: take it out of knownDifferences.ts`);
  if (!(failure instanceof CaseFailure)) throw failure;
  if (!failure.message.startsWith(known.fails)) {
    throw new CaseFailure(`${c.id} is a known difference, but it fails in another way: ${failure.message}`);
  }
}

function checkKnown(f: BehaviourFile, known: KnownDifference[]): void {
  const seen = new Set<string>();
  for (const { id } of known) {
    if (!f.cases.some((c) => c.id === id && c.native_only == null)) throw new CaseFailure(`${id}: no such case here`);
    if (seen.has(id)) throw new CaseFailure(`${id}: listed twice`);
    seen.add(id);
  }
}

beforeAll(() => {
  // eslint-disable-next-line no-console
  console.log(
    [
      `behaviour-cases.json: ${file.cases.length - native.length} of ${file.cases.length} cases run here, ${knownDifferences.length} of them known differences.`,
      ...knownDifferences.map((d) => `  differs: ${d.id}: ${d.why} (${d.code})`),
      `${native.length} cases are for native SDKs only:`,
      ...native.map((c) => `  not run: ${c.id}: ${c.native_only}`),
    ].join('\n'),
  );
});

it('the known differences name cases that run here', () => checkKnown(file, knownDifferences));

for (const c of file.cases) {
  if (c.native_only != null) continue;
  const known = knownDifferences.find((d) => d.id === c.id);
  for (const platform of platformsOf(c)) {
    it(`${c.id} (${platform})${known ? ': known difference' : ''}`, () => runAsListed(file, c, platform, known));
  }
}

describe('the runner', () => {
  /** The file with one case, [steps], and [more] on that case. */
  const only = (steps: Json[], more: Json = {}): BehaviourFile =>
    checkFile({
      ...file,
      cases: [
        {
          id: 'made-up',
          topic: 'none',
          about: "A case of the runner's own tests.",
          source: ['none'],
          start: { setup: 'installed' },
          steps,
          ...more,
        },
      ],
    });
  const run = (steps: Json[], known?: KnownDifference) => {
    const made = only(steps);
    return runAsListed(made, made.cases[0], 'android', known);
  };
  const launch = { launch: {} };
  const track = { track_event: { name: 'a' } };
  const flush = { flush: {} };

  it.each<[string, Json[], Json]>([
    ['step', [{ jump: {} }], {}],
    ['field of a step', [{ launch: { fast: true } }], {}],
    ['expectation', [{ expect: { mood: 'good' } }], {}],
    ['matcher', [{ expect: { requests: [{ send: 'POST /x', body: { a: { $like: 1 } } }] } }], {}],
    ['field of a case', [launch], { note: 'x' }],
    ['step in a case that is for native SDKs only', [{ jump: {} }], { native_only: 'x' }],
  ])('refuses a %s it does not know', (_what, steps, more) => {
    expect(() => only(steps, more)).toThrow(FormatError);
  });

  it('fails on a request a case does not expect', async () => {
    await expect(run([launch, track, flush])).rejects.toThrow('not expected');
    await expect(run([launch, track, flush, { expect: { requests: [] } }])).rejects.toThrow('1 sent, expected 0');
  });

  it('fails on a request that is missing or different', async () => {
    const events = (name: string) => ({
      expect: { requests: [{ send: 'POST /api/v1/events', body: { events: [{ event_name: name }] } }] },
    });
    await run([launch, track, flush, events('a')]);
    await expect(run([launch, events('a')])).rejects.toThrow('0 sent');
    await expect(run([launch, track, flush, events('b')])).rejects.toThrow('event_name is "a", expected "b"');
  });

  it('fails on a delivery a case does not expect', async () => {
    await expect(
      run([
        { listen: { links: 'a' } },
        launch,
        { link: 'https://demo.adto.app/spring' },
        { expect: { requests: [{ send: 'POST /api/v1/clicks' }, { send: 'POST /api/v1/app-opens' }] } },
      ]),
    ).rejects.toThrow('delivered to "a" and not expected');
  });

  it('fails on a call that fails, or does not though it should', async () => {
    await expect(run([track])).rejects.toThrow('track_event failed');
    await expect(run([launch, { set_enabled: true, fails: true }])).rejects.toThrow('set_enabled did not fail');
  });

  it('fails when a known difference is gone or has changed', async () => {
    const known = (fails: string, id = 'made-up') => ({ id, fails, why: 'x', code: 'x' });
    const wrong = [launch, { expect: { enabled: false } }];
    await run(wrong, known('step 2 (expect): enabled is true'));
    await expect(run(wrong, known('step 2 (expect): requests'))).rejects.toThrow('fails in another way');
    await expect(run([launch], known('step 2 (expect): enabled is true'))).rejects.toThrow('no longer fails');
    expect(() => checkKnown(only([launch]), [known('x', 'nobody')])).toThrow('nobody');
  });
});
