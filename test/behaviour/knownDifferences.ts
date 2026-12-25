/**
 * Cases this SDK is known not to follow yet, and where that is in the code.
 * Flutter is the reference. The case still runs: it must fail as `fails`
 * says, so an entry whose difference is gone, or has changed, fails the test.
 */
export type KnownDifference = {
  id: string;
  /** How the failure begins, the same on every platform of the case. */
  fails: string;
  why: string;
  code: string;
};

export const knownDifferences: KnownDifference[] = [
  {
    id: 'early-link',
    fails: 'step 5 (expect): POST /api/v1/clicks: 0 sent, expected 1',
    why: 'the SDK listens for links only once the settings are loaded, so one that arrives before is lost',
    code: 'src/Adto.ts: doInitialize awaits loadSdkConfig and startTelemetry before setupLinking',
  },
  {
    id: 'early-initial-link',
    fails: 'step 5 (expect): links.a has 0 entries, expected 1',
    why: 'a launch link the app reads during the start is returned, but no longer reaches the listener',
    code: 'src/Adto.ts: getInitialLink takes the link in processOnce and emits nothing; setupLinking then sees a repeat',
  },
  {
    id: 'early-slow-settings',
    fails: 'step 3 (expect): POST /api/v1/app-installs: 1 sent, expected 0',
    why: 'the first launch waits 1.5 seconds for its settings, not 2.5, and gives a later answer up',
    code: 'src/Adto.ts: loadSdkConfig calls fetchSdkConfig(1500), which aborts the request',
  },
  {
    id: 'install-lost-across-a-no',
    fails: 'step 8 (expect): POST /api/v1/app-installs: 1 sent, expected 0',
    why: 'an answer to a batch from before a no and a yes still registers the install again',
    code: 'src/Adto.ts: postEventsBatch calls recoverInstall without asking stillWanted after the answer',
  },
  {
    id: 'link-delivered-in-order',
    fails: 'step 4 (expect): links.a has 1 entries, expected 0',
    why: 'a listener gets links as their details arrive, not in the order they were opened',
    code: 'src/Adto.ts: handleIncomingLink emits as soon as its own link is processed',
  },
  {
    id: 'link-slow-details',
    fails: 'step 7 (expect): links.a has 0 entries, expected 1',
    why: 'a link waits up to 30 seconds for its details, not 4',
    code: 'src/Adto.ts: processLink calls resolveLink, which has no timeout of its own (HTTP_TIMEOUT_MS)',
  },
  {
    id: 'link-does-not-hold-the-start',
    fails: 'step 2 (expect): POST /api/v1/app-installs/install-1/claim: 0 sent, expected 1',
    why: 'initialize waits for the details of the launch link, and a late referrer waits for initialize',
    code: 'src/Adto.ts: setupLinking awaits handleIncomingLink; maybeLateClaim comes after it',
  },
  {
    id: 'event-no-and-yes-during-a-batch',
    fails: 'step 9 (expect): POST /api/v1/events: 0 sent, expected 1',
    why: 'the flush a yes asks for is skipped while an older batch is on its way, so the events wait for the next tick',
    code: 'src/internal/eventQueue.ts: flush returns while sending, and nothing asks again when that ends',
  },
  {
    id: 'event-amount-not-a-number',
    fails: 'step 5 (expect): POST /api/v1/events body.events has 2 entries, expected 1',
    why: 'a purchase whose amount is not a number is sent with revenue null',
    code: 'src/Adto.ts: trackConversion does not check that the revenue is finite',
  },
];
