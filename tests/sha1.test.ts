/**
 * The SHA-1 a picture is named by, against the published digests, and
 * against digests worked out elsewhere (`printf … | shasum`) at the lengths
 * where the padding changes shape.
 */

import { describe, expect, test } from 'vitest';
import { sha1Hex } from '../src/sha1';

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('sha1Hex', () => {
  test('the published digests', () => {
    expect(sha1Hex(utf8(''))).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    expect(sha1Hex(utf8('abc'))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1Hex(utf8('a'.repeat(1_000_000)))).toBe('34aa973cd4c4daa4f61eeb2bdbad27316534016f');
  });

  test('the other vectors of the standard, of two blocks each', () => {
    expect(sha1Hex(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe('84983e441c3bd26ebaae4aa1f95129e5e54670f1');
    expect(
      sha1Hex(utf8('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu')),
    ).toBe('a49b2446a02c645bf419f995b67091253a04a259');
    expect(sha1Hex(utf8('The quick brown fox jumps over the lazy dog'))).toBe('2fd4e1c67a2d28fced849ee1bb76e7391b93eb12');
  });

  test('every length around the ends of a block', () => {
    const digests: Record<number, string> = {
      1: '86f7e437faa5a7fce15d1ddcb9eaeaea377667b8',
      55: 'c1c8bbdc22796e28c0e15163d20899b65621d65a',
      56: 'c2db330f6083854c99d4b5bfb6e8f29f201be699',
      57: 'f08f24908d682555111be7ff6f004e78283d989a',
      63: '03f09f5b158a7a8cdad920bddc29b81c18a551f5',
      64: '0098ba824b5c16427bd7a1122a5a442a25ec644d',
      65: '11655326c708d70319be2610e8a57d9a5b959d3b',
      119: 'ee971065aaa017e0632a8ca6c77bb3bf8b1dfc56',
      120: 'f34c1488385346a55709ba056ddd08280dd4c6d6',
      121: 'fa6b5a6f8ac27182f838fe7841ec6d2aef3ade29',
      127: '89d95fa32ed44a7c610b7ee38517ddf57e0bb975',
      128: 'ad5b3fdbcb526778c2839d2f151ea753995e26a0',
      129: 'd96debf1bdcbc896e6c134ea76e8141f40d78536',
      1000: '291e9a6c66994949b57ba5e650361e98fc36b1ba',
    };
    for (const [length, digest] of Object.entries(digests)) {
      expect(sha1Hex(utf8('a'.repeat(Number(length)))), `${length} times "a"`).toBe(digest);
    }
  });

  test('bytes of every value, not only text', () => {
    expect(sha1Hex(Uint8Array.from({ length: 256 }, (_, i) => i))).toBe('4916d6bdb7f78e6803698cab32d1586ea457dfc8');
  });

  test('it reads the bytes it is given, not the buffer under them', () => {
    const whole = utf8(`${'x'.repeat(100)}abc${'y'.repeat(100)}`);
    expect(sha1Hex(whole.subarray(100, 103))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    // And leaves them as they were.
    expect(new TextDecoder().decode(whole)).toBe(`${'x'.repeat(100)}abc${'y'.repeat(100)}`);
  });

  test('lowercase hex, forty digits', () => {
    expect(sha1Hex(utf8('Inkboard'))).toMatch(/^[0-9a-f]{40}$/);
  });
});
