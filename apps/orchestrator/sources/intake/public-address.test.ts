import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPublicAddress } from './public-address.ts';

test('public addresses are public', () => {
  for (const address of ['140.82.121.4', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '2a00:1450::1']) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test('this computer, private networks and cloud key services are not public', () => {
  const addresses = [
    '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '169.254.170.2', '100.64.0.1', '100.100.100.200', '192.0.0.192', '168.63.129.16', '224.0.0.1', '255.255.255.255',
  ];
  for (const address of addresses) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('IPv6 forms of the same, and forms that hide an IPv4 address, are not public', () => {
  const addresses = [
    '::1', '::', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:0:7f00:1::', '2001:db8::1',
  ];
  for (const address of addresses) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('what is not a numeric address is not public', () => {
  for (const text of ['', 'localhost', '127.1', '0x7f.0.0.1', '2130706433']) {
    assert.equal(isPublicAddress(text), false, text);
  }
});
