import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import Adto, { AdtoPasteButton, type AdtoAppInstallResponse, type AdtoLinkClick } from 'react-native-adto';

// An SDK key (adto_pub_…) from the dashboard, Settings → SDK keys; never the account key.
const apiKey = process.env.EXPO_PUBLIC_ADTO_API_KEY ?? '';
const baseUrl = process.env.EXPO_PUBLIC_ADTO_BASE_URL || undefined;
const linkRootDomain = process.env.EXPO_PUBLIC_ADTO_LINK_ROOT_DOMAIN || undefined;

type Screen = 'home' | 'product' | 'invite';

export default function App() {
  const [status, setStatus] = useState('starting');
  const [verdict, setVerdict] = useState<AdtoAppInstallResponse | null>(null);
  const [lastClick, setLastClick] = useState<AdtoLinkClick | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [log, setLog] = useState<string[]>([]);
  const note = (line: string) => setLog((l) => [`${new Date().toLocaleTimeString()} ${line}`, ...l].slice(0, 20));

  useEffect(() => {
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
      note(`opened by /${click.slug}${route ? ` → ${route}` : ''}`);
      if (route?.startsWith('products/')) setScreen('product');
    });
    const installs = Adto.onAppInstalled((v) => {
      setVerdict(v);
      note(v.matched ? `install credited to /${v.slug} (${v.matchSource}, ${v.matchConfidence})` : 'organic install');
      if (v.deepLink?.startsWith('products/')) setScreen('product');
    });
    Adto.initialize({ apiKey, baseUrl, linkRootDomain, enableDebugLogging: __DEV__ })
      .then(() => setStatus('ready'))
      .catch((e: unknown) => setStatus(`initialize failed: ${String(e)}`));
    return () => {
      clicks.remove();
      installs.remove();
    };
  }, []);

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
              onPress={act('purchase sent', () =>
                Adto.trackConversion({ revenue: 4.99, currency: 'EUR', transactionId: `T${Date.now()}`, store: 'app_store' }),
              )}
            />
            <Button label="custom" onPress={act('level_up sent', () => Adto.trackEvent('level_up', { level: 3 }))} />
            <Button label="flush" onPress={act('flushed', () => Adto.flush())} />
          </View>
        </Section>

        {screen === 'invite' ? (
          <Section title="I have an invite link">
            <Text style={styles.muted}>iOS 16+: pastes a copied AdTo link without the paste alert.</Text>
            <AdtoPasteButton style={styles.paste} onPaste={(url) => note(`pasted ${url}`)} />
          </Section>
        ) : null}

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
