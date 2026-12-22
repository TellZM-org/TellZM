import { BlockList, isIPv6 } from "node:net";

/** Where a reverse proxy in front of the API can be: this machine, a private network, or the shared range (RFC 6598). */
const PROXY_NETWORKS = new BlockList();
PROXY_NETWORKS.addSubnet("127.0.0.0", 8);
PROXY_NETWORKS.addSubnet("10.0.0.0", 8);
PROXY_NETWORKS.addSubnet("172.16.0.0", 12);
PROXY_NETWORKS.addSubnet("192.168.0.0", 16);
PROXY_NETWORKS.addSubnet("169.254.0.0", 16);
PROXY_NETWORKS.addSubnet("100.64.0.0", 10);
PROXY_NETWORKS.addAddress("::1", "ipv6");
PROXY_NETWORKS.addSubnet("fc00::", 7, "ipv6");
PROXY_NETWORKS.addSubnet("fe80::", 10, "ipv6");

/**
 * Fastify's `trustProxy`: exactly one proxy, the one that opened the connection. What it wrote last in X-Forwarded-For
 * is the visitor; everything before that came from the visitor and may be forged. The number 1 said the same in Fastify
 * 4. Fastify 5 reads a number as "trust nobody", and then all visitors have the address of the proxy and one rate limit.
 */
export function trustOneProxy(address: string, hop: number): boolean {
  if (hop !== 0 || !address) return false;
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
  return PROXY_NETWORKS.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
}
