import { createHash, createHmac, randomBytes } from 'crypto';
import { hex, hmacSha256, sha256, utf8 } from '../src/internal/sha256';
import { sdkSignatureHeaders } from '../src/internal/signature';

const sha = (s: string) => hex(sha256(utf8(s)));

describe('SHA-256 (FIPS 180-4)', () => {
  it('matches the NIST vectors', () => {
    expect(sha('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(sha('a'.repeat(1_000_000))).toBe('cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
  });

  it('matches Node for every length around the block boundaries, and for random input', () => {
    for (let n = 0; n < 200; n++) {
      const bytes = randomBytes(n);
      expect(hex(sha256(new Uint8Array(bytes)))).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
  });

  it('encodes UTF-8 like Node, astral characters and lone surrogates included', () => {
    for (const s of ['é', '日本語', '🎉 party', 'a\ud800b', '\udc00']) {
      expect(Buffer.from(utf8(s)).toString('hex')).toBe(Buffer.from(s, 'utf8').toString('hex'));
    }
  });
});

describe('HMAC-SHA256 (RFC 4231)', () => {
  const h = (key: Uint8Array, data: Uint8Array) => hex(hmacSha256(key, data));
  const bytes = (hexStr: string) => new Uint8Array(Buffer.from(hexStr, 'hex'));

  it('test cases 1, 2 and 6 (a key longer than the block)', () => {
    expect(h(bytes('0b'.repeat(20)), utf8('Hi There'))).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
    expect(h(utf8('Jefe'), utf8('what do ya want for nothing?'))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
    expect(h(bytes('aa'.repeat(131)), utf8('Test Using Larger Than Block-Size Key - Hash Key First'))).toBe(
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    );
  });

  it('matches Node for random keys and messages', () => {
    for (let i = 0; i < 50; i++) {
      const key = randomBytes(1 + ((i * 7) % 150));
      const msg = randomBytes(i * 13);
      expect(h(new Uint8Array(key), new Uint8Array(msg))).toBe(createHmac('sha256', key).update(msg).digest('hex'));
    }
  });
});

describe('the request signature', () => {
  const key = 'dtg_pub_0123456789abcdef0123456789abcdef';

  it('is v1 = HMAC(apiKey, "<ts>.<sha256hex(body)>") with the timestamp in whole seconds', () => {
    const body = '{"slug":"spring"}';
    const headers = sdkSignatureHeaders(key, body, 1_792_040_812_219);
    expect(headers['x-dectog-timestamp']).toBe('1792040812');
    const bodyHash = createHash('sha256').update(body).digest('hex');
    const mac = createHmac('sha256', key).update(`1792040812.${bodyHash}`).digest('hex');
    expect(headers['x-dectog-signature']).toBe(`v1=${mac}`);
  });

  it('signs the empty string for a GET, and the key is the MAC key', () => {
    const empty = createHash('sha256').update('').digest('hex');
    const a = sdkSignatureHeaders(key, '', 1_000_000);
    expect(a['x-dectog-signature']).toBe(`v1=${createHmac('sha256', key).update(`1000.${empty}`).digest('hex')}`);
    expect(sdkSignatureHeaders('dtg_pub_ffffffffffffffffffffffffffffffff', '', 1_000_000)['x-dectog-signature']).not.toBe(
      a['x-dectog-signature'],
    );
  });
});
