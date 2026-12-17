import { expect, it } from 'vitest';
import { maskIp } from './ip.js';

it.each([
  ['203.0.113.77', '203.0.113.0/24'],
  ['::ffff:203.0.113.77', '203.0.113.0/24'],
  ['2001:db8:abcd:12:1::7', '2001:db8:abcd::/48'],
  ['2001:db8::1', '2001:db8:0::/48'],
  ['fe80::1%eth0', 'fe80:0:0::/48'],
  ['::1', '0:0:0::/48'],
  ['nonsense', null],
])('shortens %s to %s', (address, expected) => {
  expect(maskIp(address)).toBe(expected);
});
