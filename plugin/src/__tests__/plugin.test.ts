import { type ConfigPlugin, WarningAggregator, withInfoPlist } from 'expo/config-plugins';
import withAdto from '../index';

jest.mock('expo/config-plugins', () => ({
  ...jest.requireActual('expo/config-plugins'),
  WarningAggregator: { addWarningIOS: jest.fn() },
}));
const warn = jest.mocked(WarningAggregator.addWarningIOS);
beforeEach(() => warn.mockClear());

/** Another tool's plugin, which writes its own address. */
const withTool: ConfigPlugin = (config) =>
  withInfoPlist(config, (c) => {
    c.modResults.AttributionCopyEndpoint = 'https://tool.example.com';
    return c;
  });

/** What the plugin does to the Info.plist of `expo prebuild`. */
async function infoPlist(
  options: Record<string, unknown>,
  before: Record<string, unknown>,
  tool?: 'listed before' | 'listed after',
): Promise<Record<string, unknown>> {
  let config: ReturnType<ConfigPlugin> = { name: 'App', slug: 'app' };
  if (tool === 'listed before') config = withTool(config);
  config = withAdto(config, { username: 'acme', ...options });
  if (tool === 'listed after') config = withTool(config);
  const mod = config.mods!.ios!.infoPlist as unknown as (c: unknown) => Promise<{ modResults: Record<string, unknown> }>;
  const done = await mod({ ...config, modResults: before, modRequest: {} });
  return done.modResults;
}

const ADTO = { NSAdvertisingAttributionReportEndpoint: 'https://adto.app', AttributionCopyEndpoint: 'https://adto.app' };

describe('appleAdReports', () => {
  it('is off without the option', async () => {
    expect(await infoPlist({}, { CFBundleName: 'App' })).toEqual({ CFBundleName: 'App' });
    const foreign = { AttributionCopyEndpoint: 'https://tool.example.com' };
    expect(await infoPlist({ appleAdReports: false }, foreign)).toEqual(foreign);
    expect(warn).not.toHaveBeenCalled();
  });

  it('writes the two lines', async () => {
    expect(await infoPlist({ appleAdReports: true }, { CFBundleName: 'App' })).toEqual({ CFBundleName: 'App', ...ADTO });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns through Expo when another address is there', async () => {
    const before = { ...ADTO, NSAdvertisingAttributionReportEndpoint: 'https://tool.example.com' };
    expect(await infoPlist({ appleAdReports: true }, before)).toEqual(before);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('react-native-adto', expect.stringContaining('NSAdvertisingAttributionReportEndpoint'));
  });

  // Expo runs the plugin that is listed last first.
  it.each(['listed before', 'listed after'] as const)('sees the address of another plugin, %s it', async (place) => {
    expect(await infoPlist({ appleAdReports: true }, {}, place)).toEqual({
      ...ADTO,
      AttributionCopyEndpoint: 'https://tool.example.com',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('react-native-adto', expect.stringContaining('AttributionCopyEndpoint'));
  });
});
