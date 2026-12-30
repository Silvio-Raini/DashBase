// Tells whether a request came straight from the local network. The answer
// only picks an upload limit for the signed-in owner and must never grant
// access: clients can forge every header read here.

import { BlockList, isIP } from "node:net";

/** Set by Cloudflare and other CDNs or tunnels in front of the server. */
const REMOTE_HEADERS = [
    "cdn-loop",
    "true-client-ip",
    "x-amz-cf-id",
    "fastly-client-ip",
    "fly-client-ip",
    "tailscale-funnel-request",
    "x-vercel-id",
    "x-azure-ref",
    "x-azure-clientip",
    "x-sucuri-clientip",
    "x-appengine-user-ip",
];

const ADDRESS_HEADERS = ["x-forwarded-for", "x-original-forwarded-for", "x-real-ip"];

/** Headers that show a proxy relayed the request. */
const PROXY_HEADERS = [...ADDRESS_HEADERS, "x-forwarded-host", "x-forwarded-proto", "forwarded", "via"];

/** Loopback, private and link-local ranges. Shared carrier space (100.64/10) is left out. */
const LOCAL_RANGES = [
    "127.0.0.0/8",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "::1/128",
    "fc00::/7",
    "fe80::/10",
];

interface Address {
    ip: string;
    family: "ipv4" | "ipv6";
}

/** Reads an address as sockets and proxies write it, with or without port. */
function parseAddress(raw: string): Address | null {
    let value = raw.trim().replace(/^"(.*)"$/, "$1");
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
    if (bracketed) value = bracketed[1]!;
    else value = value.replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
    value = value.replace(/%[\w.-]+$/, "");
    const version = isIP(value);
    if (version === 4) return { ip: value, family: "ipv4" };
    if (version !== 6) return null;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(value);
    if (mapped) return { ip: mapped[1]!, family: "ipv4" };
    return { ip: value, family: "ipv6" };
}

/** Parses addresses and CIDR ranges. Null when an entry is invalid. */
export function parseNetworks(entries: readonly string[]): BlockList | null {
    const list = new BlockList();
    for (const entry of entries) {
        const [host = "", prefix, ...rest] = entry.trim().split("/");
        const address = parseAddress(host);
        if (!address || rest.length > 0) return null;
        if (prefix === undefined) {
            list.addAddress(address.ip, address.family);
            continue;
        }
        const bits = Number(prefix);
        if (!/^\d{1,3}$/.test(prefix) || bits > (address.family === "ipv4" ? 32 : 128)) return null;
        list.addSubnet(address.ip, bits, address.family);
    }
    return list;
}

const LOCAL = parseNetworks(LOCAL_RANGES)!;

function isLocal(raw: string): boolean {
    const address = parseAddress(raw);
    return address != null && LOCAL.check(address.ip, address.family);
}

function hasRemoteMarker(headers: Headers): boolean {
    for (const [name] of headers) {
        if (name.startsWith("cf-") || REMOTE_HEADERS.includes(name)) return true;
    }
    return false;
}

/** Every client address the proxy headers name. An unreadable entry stays in and fails the check. */
function forwardedAddresses(headers: Headers): string[] {
    const found: string[] = [];
    for (const name of ADDRESS_HEADERS) {
        const value = headers.get(name);
        if (value != null) found.push(...value.split(","));
    }
    const forwarded = headers.get("forwarded");
    if (forwarded != null) {
        for (const hop of forwarded.split(",")) {
            const match = /(?:^|;)\s*for=("[^"]*"|[^;]*)/i.exec(hop);
            found.push(match?.[1] ?? "");
        }
    }
    return found;
}

export interface NetworkRequest {
    headers: Headers;
    /** Address of the socket peer; unknown outside a real connection. */
    peer: string | undefined;
}

export interface NetworkPolicy {
    trustProxy: boolean;
    publicOrigin: string;
    /** Peers whose forwarded addresses count. Null trusts every local peer. */
    trustedProxies: BlockList | null;
}

/** True only when every signal points to the local network. */
export function isLocalRequest({ headers, peer }: NetworkRequest, policy: NetworkPolicy): boolean {
    if (hasRemoteMarker(headers)) return false;
    const socket = peer ? parseAddress(peer) : null;
    if (!socket) return false;
    if (!policy.trustProxy) {
        if (PROXY_HEADERS.some((name) => headers.has(name))) return false;
        // The server speaks plain HTTP, so HTTPS means something unseen sits in front.
        if (policy.publicOrigin.startsWith("https:")) return false;
        return LOCAL.check(socket.ip, socket.family);
    }
    // Behind a proxy the peer is the proxy itself, also for traffic from outside.
    if (!(policy.trustedProxies ?? LOCAL).check(socket.ip, socket.family)) return false;
    const addresses = forwardedAddresses(headers);
    return addresses.length > 0 && addresses.every(isLocal);
}
