// Decides whether a network address belongs to the public internet. A user's link is fetched by
// our server, so without this check a link could reach what only the server can: its own
// programs, the network behind it, or the cloud service that hands out its keys.
import { BlockList, isIP } from 'node:net';

// Every IPv4 range that IANA lists as not globally reachable, and two more: 192.88.99.0/24, an
// old tunnel, and 168.63.129.16, at which Microsoft's cloud serves its own machines.
const NOT_PUBLIC_IPV4: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['168.63.129.16', 32],
];

// For IPv6 the other way round: only 2000::/3 is given out for public use, so everything outside
// it is refused, and with it every form that hides an IPv4 address such as ::ffff:127.0.0.1.
const PUBLIC_IPV6: readonly [string, number] = ['2000::', 3];
// Inside it: protocol assignments and tunnels (which can hide an IPv4 address too), and the
// addresses kept for documentation.
const NOT_PUBLIC_IPV6: readonly [string, number][] = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

const notPublicIPv4 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_IPV4) {
  notPublicIPv4.addSubnet(network, prefix, 'ipv4');
}
const publicIPv6 = new BlockList();
publicIPv6.addSubnet(...PUBLIC_IPV6, 'ipv6');
const notPublicIPv6 = new BlockList();
for (const [network, prefix] of NOT_PUBLIC_IPV6) {
  notPublicIPv6.addSubnet(network, prefix, 'ipv6');
}

// `address` is a numeric address, as a name lookup returns it. Anything else is not public.
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    return !notPublicIPv4.check(address, 'ipv4');
  }
  if (version === 6) {
    return publicIPv6.check(address, 'ipv6') && !notPublicIPv6.check(address, 'ipv6');
  }
  return false;
}
