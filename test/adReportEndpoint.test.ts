import { adReportEndpoint } from '../src/internal/adReportEndpoint';
import { ADTO_ADDRESSES, OTHER_ADDRESSES } from './adReportAddresses';

// What the two Info.plist keys for Apple's copies of ad reports say.
const SKAN = 'NSAdvertisingAttributionReportEndpoint';
const AAK = 'AttributionCopyEndpoint';
const ADTO = 'https://adto.app';
const OTHER = 'https://tool.example.com';

describe('the address for Apple’s ad reports', () => {
  it.each(ADTO_ADDRESSES)('%j is AdTo’s', (address) => expect(adReportEndpoint({ [SKAN]: address, [AAK]: address })).toBe('adto'));
  it.each(OTHER_ADDRESSES)('%j is another one', (address) => expect(adReportEndpoint({ [SKAN]: address, [AAK]: address })).toBe('other'));

  it.each([
    [SKAN, AAK],
    [AAK, SKAN],
  ])('only %s is a part, whatever %s holds', (one, two) => {
    expect(adReportEndpoint({ [one]: ADTO })).toBe('partial');
    for (const rest of ['', ' \n', OTHER]) expect(adReportEndpoint({ [one]: ADTO, [two]: rest })).toBe('partial');
  });

  it('without AdTo, one other address is another tool', () => {
    expect(adReportEndpoint({ [SKAN]: OTHER })).toBe('other');
    expect(adReportEndpoint({ [AAK]: OTHER })).toBe('other');
    expect(adReportEndpoint({ [SKAN]: ' ', [AAK]: OTHER })).toBe('other');
  });

  it('a key that is missing or blank is none', () => {
    expect(adReportEndpoint({})).toBe('none');
    expect(adReportEndpoint({ [SKAN]: '' })).toBe('none');
    expect(adReportEndpoint({ [SKAN]: ' ', [AAK]: '\n' })).toBe('none');
    expect(adReportEndpoint({ AnotherKey: ADTO })).toBe('none');
  });
});
