import cases from './fixtures/url-cases.json';
import { parseDectogUrl } from '../src/internal/urlParser';
import { parseUri } from '../src/internal/uri';

/** The golden link-URL cases every DecTog SDK runs (synced from flutter_dectog). */
type Case = {
  name: string;
  url: string;
  baseUrl: string;
  linkRootDomain?: string;
  linkDomains?: string[];
  username?: string;
  expect: { username: string; slug: string } | null;
};

describe('url-cases.json', () => {
  for (const c of (cases as { cases: Case[] }).cases) {
    it(c.name, () => {
      const uri = parseUri(c.url);
      expect(uri).not.toBeNull();
      expect(
        parseDectogUrl(uri!, c.baseUrl, { linkRootDomain: c.linkRootDomain, linkDomains: c.linkDomains, username: c.username }),
      ).toEqual(c.expect);
    });
  }

  it('keeps the whole URI, the app route included, for the app router', () => {
    const raw = 'istoria://products/42?color=black&dtg_click=abc123&dtg_l=demo/welcome';
    const uri = parseUri(raw)!;
    expect(uri.raw).toBe(raw);
    expect(uri.queryParameters).toMatchObject({ dtg_click: 'abc123', color: 'black' });
  });
});
