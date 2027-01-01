import { adReportEndpoint } from '../src/internal/adReportEndpoint';

// What the two Info.plist keys for Apple's copies of ad reports say.
const SKAN = 'NSAdvertisingAttributionReportEndpoint';
const AAK = 'AttributionCopyEndpoint';
const OTHER = 'https://tool.example.com';

describe('the address for Apple’s ad reports', () => {
  it.each(['https://adto.app', 'https://adto.app/', 'https://AdTo.App', 'https://ADTO.APP/'])('%s is AdTo’s, in either key', (address) => {
    expect(adReportEndpoint({ [SKAN]: address })).toBe('adto');
    expect(adReportEndpoint({ [AAK]: address })).toBe('adto');
  });

  it('one key with it is enough', () => {
    expect(adReportEndpoint({ [SKAN]: OTHER, [AAK]: 'https://adto.app' })).toBe('adto');
    expect(adReportEndpoint({ [SKAN]: 'https://adto.app', [AAK]: OTHER })).toBe('adto');
  });

  it.each([
    OTHER,
    'http://adto.app',
    'https://adto.app//',
    'https://adto.app/reports',
    'https://adto.app.example.com',
    'https://notadto.app',
    'https://www.adto.app',
    'adto.app',
  ])('%s is another one', (address) => expect(adReportEndpoint({ [AAK]: address })).toBe('other'));

  it('a key that is missing or blank is none', () => {
    expect(adReportEndpoint({})).toBe('none');
    expect(adReportEndpoint({ [SKAN]: '' })).toBe('none');
    expect(adReportEndpoint({ [SKAN]: ' ', [AAK]: '\n' })).toBe('none');
    expect(adReportEndpoint({ [SKAN]: ' ', [AAK]: OTHER })).toBe('other');
  });
});
