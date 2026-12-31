import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import Adto, { AdtoPasteButton, type AdtoAppInstallResponse, type AdtoLinkClick } from 'react-native-adto';

// An SDK key (adto_pub_…) from the dashboard, Settings → SDK keys; never the account key.
const apiKey = process.env.EXPO_PUBLIC_ADTO_API_KEY ?? '';
const baseUrl = process.env.EXPO_PUBLIC_ADTO_BASE_URL || undefined;
const linkRootDomain = process.env.EXPO_PUBLIC_ADTO_LINK_ROOT_DOMAIN || undefined;

type Screen = 'home' | 'product' | 'invite';

const clock = (at: Date) => `${at.toTimeString().slice(0, 8)}.${String(at.getMilliseconds()).padStart(3, '0')}`;

// Every line is on the screen and in the device's log (adb logcat -s ReactNativeJS, Console.app).
let show = (_line: string) => {};
const note = (text: string) => {
  const line = `${clock(new Date())} ${text}`;
  console.log(`[example] ${line}`);
  show(line);
};

// What can credit an install, as a registration or a claim names it.
const signals = ['claim_source', 'install_referrer', 'meta_referrer', 'clipboard_url', 'asa_token', 'ad_id'];

// To see what the SDK sends and when: each request, with the events in a batch, or the names of the
// signals in a registration or claim. Never the key, a body or a signal's value.
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const path = /\/api\/v1\/[^?]*/.exec(String(input))?.[0];
  if (!path) return send(input, init);
  const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : {};
  let what = path.slice('/api/v1/'.length).replace(/^app-installs\/[^/]+/, 'app-installs/…');
  if (path.endsWith('/events')) {
    what += ` [${(body.events as Record<string, string>[]).map((e) => e.event_name ?? e.type).join(', ')}]`;
  } else if (path.endsWith('/app-installs') || path.endsWith('/claim')) {
    what += ` {${signals.filter((name) => name in body).join(', ') || 'no signal'}}`;
  }
  try {
    const answer = await send(input, init);
    note(`request ${what}: ${answer.status}`);
    return answer;
  } catch (e) {
    note(`request ${what}: no answer`);
    throw e;
  }
};

export default function App() {
  const [status, setStatus] = useState('starting');
  const [verdict, setVerdict] = useState<AdtoAppInstallResponse | null>(null);
  const [lastClick, setLastClick] = useState<AdtoLinkClick | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [log, setLog] = useState<string[]>([]);

  const links = useRef(0);
  const stopListening = useRef(() => {});

  const start = () => {
    if (!apiKey) {
      setStatus('Set EXPO_PUBLIC_ADTO_API_KEY to an SDK key (adto_pub_…) and restart.');
      return;
    }
    // Subscribe before initialize. If nothing was listening, the first listener
    // can still get the launch link within 60 seconds unless a newer tap replaces it.
    const clicks = Adto.onLinkClick((click) => {
      setLastClick(click);
      // Route on the link: adto_deeplink first, then the link's own deep-link path.
      const route = click.clickParams?.deepLink ?? click.linkResolution?.iosDeepLinkPath ?? null;
      note(
        `link ${++links.current}: /${click.slug}${route ? ` → ${route}` : ''}, arrived ${clock(click.receivedAt)}, ${click.linkResolution ? 'with' : 'without'} details`,
      );
      if (route?.startsWith('products/')) setScreen('product');
    });
    const installs = Adto.onAppInstalled((v) => {
      setVerdict(v);
      note(v.matched ? `install credited to /${v.slug} (${v.matchSource}, ${v.matchConfidence})` : 'organic install');
      if (v.deepLink?.startsWith('products/')) setScreen('product');
    });
    stopListening.current = () => {
      clicks.remove();
      installs.remove();
    };
    const started = Date.now();
    Adto.initialize({ apiKey, baseUrl, linkRootDomain, enableDebugLogging: __DEV__ })
      .then(() => {
        note(`initialize took ${Date.now() - started} ms`);
        setStatus('ready');
      })
      .catch((e: unknown) => {
        note(`initialize failed: ${String(e)}`);
        setStatus(`initialize failed: ${String(e)}`);
      });
  };

  useEffect(() => {
    show = (line) => setLog((l) => [line, ...l].slice(0, 60));
    start();
    return () => stopListening.current();
  }, []);

  // As a cleanup and a new start in one turn, without awaiting the dispose. It
  // drops the listeners, so the start subscribes again.
  const restart = () => {
    setStatus('starting');
    Adto.dispose()
      .then(() => note('disposed'))
      .catch((e: unknown) => note(`dispose failed: ${String(e)}`));
    start();
  };

  // Report each screen; the dashboard shows what people reached after a link.
  useEffect(() => {
    if (status === 'ready') Adto.trackScreenView(screen).catch(() => undefined);
  }, [screen, status]);

  const act = (label: string, run: () => Promise<unknown>) => () =>
    run()
      .then(() => note(label))
      .catch((e: unknown) => note(`${label} failed: ${String(e)}`));

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text style={styles.title}>AdTo example</Text>
        <Text style={styles.muted}>{status}</Text>

        <Section title="Screens">
          <View style={styles.row}>
            {(['home', 'product', 'invite'] as Screen[]).map((s) => (
              <Button key={s} label={s} active={s === screen} onPress={() => setScreen(s)} />
            ))}
          </View>
        </Section>

        <Section title="Install verdict">
          <Text style={styles.mono}>
            {verdict
              ? JSON.stringify(
                  {
                    matched: verdict.matched,
                    slug: verdict.slug,
                    source: verdict.matchSource,
                    confidence: verdict.matchConfidence,
                    deepLink: verdict.deepLink,
                  },
                  null,
                  1,
                )
              : 'none yet'}
          </Text>
        </Section>

        <Section title="Last link">
          <Text style={styles.mono}>
            {lastClick
              ? `${lastClick.originalUrl}\nslug ${lastClick.slug}, resolved ${lastClick.linkResolution != null}`
              : 'Open an AdTo link to this app.'}
          </Text>
        </Section>

        <Section title="Events">
          <View style={styles.row}>
            <Button
              label="identify"
              onPress={act('identified', () => Adto.identify({ customerId: 'example-user-1', signInMethod: 'guest' }))}
            />
            <Button
              label="purchase"
              onPress={act('purchase queued', () =>
                Adto.trackConversion({ revenue: 4.99, currency: 'EUR', transactionId: `T${Date.now()}`, store: 'app_store' }),
              )}
            />
            <Button label="custom" onPress={act('level_up queued', () => Adto.trackEvent('level_up', { level: 3 }))} />
            <Button label="flush" onPress={act('flushed', () => Adto.flush())} />
          </View>
        </Section>

        {screen === 'invite' ? (
          <Section title="I have an invite link">
            <Text style={styles.muted}>iOS 16+: pastes a copied AdTo link without the paste alert.</Text>
            <AdtoPasteButton style={styles.paste} onPaste={() => note('pasted a link')} />
          </Section>
        ) : null}

        <Section title="Lifecycle">
          <View style={styles.row}>
            <Button label="dispose, then initialize" onPress={restart} />
            <Button label="logout" onPress={act('logged out', () => Adto.logout())} />
            <Button
              label="getInitialLink"
              onPress={act('getInitialLink done', async () => {
                const click = await Adto.getInitialLink();
                note(click ? `initial link: /${click.slug}, ${click.linkResolution ? 'with' : 'without'} details` : 'initial link: none');
              })}
            />
          </View>
        </Section>

        <Section title="Consent">
          <View style={styles.row}>
            <Button label="disable" onPress={act('collection off', () => Adto.setEnabled(false))} />
            <Button label="enable" onPress={act('collection on', () => Adto.setEnabled(true))} />
            <Button
              label="diagnostics"
              onPress={act('diagnostics', async () =>
                note((await Adto.diagnostics()).warnings.join('\n') || 'setup matches the dashboard'),
              )}
            />
          </View>
        </Section>

        <Section title="Log">
          {log.map((line, i) => (
            <Text key={i} style={styles.mono}>
              {line}
            </Text>
          ))}
        </Section>
      </ScrollView>
      <StatusBar style="auto" />
    </SafeAreaView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{title}</Text>
      {children}
    </View>
  );
}

function Button({ label, onPress, active }: { label: string; onPress: () => void; active?: boolean }) {
  return (
    <Pressable onPress={onPress} style={[styles.button, active && styles.active]}>
      <Text style={[styles.buttonText, active && styles.activeText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#fff' },
  page: { padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: '600' },
  muted: { color: '#64748b' },
  section: { borderWidth: StyleSheet.hairlineWidth, borderColor: '#cbd5e1', borderRadius: 10, padding: 12, gap: 8 },
  heading: { fontWeight: '600' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { borderRadius: 8, borderWidth: 1, borderColor: '#cbd5e1', paddingHorizontal: 12, paddingVertical: 6 },
  buttonText: { color: '#0f172a' },
  active: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  activeText: { color: '#fff' },
  mono: { fontFamily: 'Courier', fontSize: 12, color: '#334155' },
  paste: { width: 180, height: 44 },
});
