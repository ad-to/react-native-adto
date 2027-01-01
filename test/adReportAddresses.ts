const OTHER = 'https://tool.example.com';

/** Apple uses only the domain, so what else is in the address changes nothing.
 *  The config plugin has the same rule and these same lists (plugin/src/__tests__/setup.test.ts). */
export const ADTO_ADDRESSES = [
  'https://adto.app',
  'https://adto.app/',
  'https://adto.app//',
  'HTTPS://AdTo.App/',
  'https://adto.app/reports?a=b#c',
  'https://adto.app?a=b',
  'https://adto.app:443',
  'https://adto.app:8443/reports',
  'https://www.adto.app',
  'https://a-1.b.ADTO.app/x',
  ' https://adto.app',
  'https://adto.app \n',
  '\t https://acme.adto.app/ ',
];
export const OTHER_ADDRESSES = [
  OTHER,
  'http://adto.app',
  'adto.app',
  '//adto.app',
  'https:adto.app',
  'https://',
  'https://adto.app.example.com',
  'https://adto.app.',
  'https://myadto.app',
  'https://notadto.app/adto.app',
  'https://adtoXapp',
  'https://example.com/https://adto.app',
  'https://example.com?https://adto.app',
  'https://example.com/.adto.app',
  'https://example.com#.adto.app',
  'https://adto.app@example.com',
  'https://adto.app:443@example.com',
  'https://user@adto.app',
  'https://adto.app:44a',
  'https://.adto.app',
  'x https://adto.app',
  'https://adto.app x',
  'https:// adto.app',
];
