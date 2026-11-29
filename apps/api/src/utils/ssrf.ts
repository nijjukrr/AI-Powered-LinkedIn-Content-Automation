import dns from "node:dns/promises";
import dnsCallback from "node:dns";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { isProduction } from "../config/env.js";

export class SSRFProtectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SSRFProtectionError";
  }
}

/**
 * Custom DNS lookup interceptor that validates resolved IP at socket connection time,
 * defeating Time-of-Check to Time-of-Use (TOCTOU) DNS rebinding attacks.
 * Handles both single-address lookup and multi-address ({ all: true }) lookups used by Node transports.
 */
export function createSsrfSafeLookup(allowLocalhost: boolean) {
  return (
    hostname: string,
    options: any,
    callback?: (err: Error | null, address?: any, family?: number) => void
  ) => {
    const cb = typeof options === "function" ? options : callback;
    const opt = typeof options === "function" ? {} : options;

    dnsCallback.lookup(hostname, opt, (err, address, family) => {
      if (err) return cb(err, address, family);

      if (Array.isArray(address)) {
        for (const record of address) {
          if (record && record.address && isRestrictedIp(record.address, allowLocalhost)) {
            return cb(
              new SSRFProtectionError(
                `SSRF blocked: prohibited destination IP resolved at connection time: ${record.address}`
              ),
              address,
              family
            );
          }
        }
        return cb(null, address, family);
      }

      if (typeof address === "string") {
        if (isRestrictedIp(address, allowLocalhost)) {
          return cb(
            new SSRFProtectionError(
              `SSRF blocked: prohibited destination IP resolved at connection time: ${address}`
            ),
            address,
            family
          );
        }
      }

      return cb(null, address, family);
    });
  };
}

/**
 * Creates an HTTP/HTTPS Agent that intercepts the socket's DNS lookup directly,
 * preventing Time-of-Check to Time-of-Use (TOCTOU) DNS rebinding attacks.
 */
export function createPinnedAgent(isHttps: boolean, allowLocalhost: boolean) {
  const lookup = createSsrfSafeLookup(allowLocalhost);
  return isHttps ? new https.Agent({ lookup }) : new http.Agent({ lookup });
}

export interface SafeFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  json: <T = any>() => Promise<T>;
  text: () => Promise<string>;
}

/**
 * Checks if an IPv4 address falls within private, loopback, link-local, or cloud metadata ranges.
 */
export function isPrivateOrRestrictedIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) {
    return true; // Malformed IP, block
  }

  const [a, b] = parts;

  // 127.0.0.0/8 - Loopback
  if (a === 127) return true;

  // 10.0.0.0/8 - Private
  if (a === 10) return true;

  // 172.16.0.0/12 - Private (172.16.0.0 - 172.31.255.255)
  if (a === 172 && b >= 16 && b <= 31) return true;

  // 192.168.0.0/16 - Private
  if (a === 192 && b === 168) return true;

  // 169.254.0.0/16 - Link-Local / Cloud Metadata (169.254.169.254)
  if (a === 169 && b === 254) return true;

  // 0.0.0.0/8 - "This host" / Broadcast
  if (a === 0) return true;

  return false;
}

/**
 * Checks if an IPv6 address is loopback, unique local, link-local, or IPv4-mapped private.
 */
export function isPrivateOrRestrictedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase().trim();

  // :: or 0:0:0:0:0:0:0:0 - Unspecified address
  if (normalized === "::" || normalized === "0:0:0:0:0:0:0:0") return true;

  // ::1 or 0:0:0:0:0:0:0:1 - Loopback
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;

  // fe80::/10 - Link-local
  if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
    return true;
  }

  // fc00::/7 - Unique Local Address (ULA)
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (normalized.includes("ffff:")) {
    const afterFfff = normalized.slice(normalized.indexOf("ffff:") + 5);
    if (net.isIPv4(afterFfff)) {
      return isPrivateOrRestrictedIPv4(afterFfff);
    }
    const hexSegments = afterFfff.split(":");
    if (hexSegments.length === 2) {
      const part1 = parseInt(hexSegments[0], 16);
      const part2 = parseInt(hexSegments[1], 16);
      if (!Number.isNaN(part1) && !Number.isNaN(part2)) {
        const b1 = (part1 >> 8) & 0xff;
        const b2 = part1 & 0xff;
        const b3 = (part2 >> 8) & 0xff;
        const b4 = part2 & 0xff;
        const convertedIpv4 = `${b1}.${b2}.${b3}.${b4}`;
        return isPrivateOrRestrictedIPv4(convertedIpv4);
      }
    }
  }

  return false;
}

export function isRestrictedIp(ip: string, allowLocalhostInDev: boolean = false): boolean {
  if (net.isIPv4(ip)) {
    if (allowLocalhostInDev && !isProduction() && ip.startsWith("127.")) {
      return false;
    }
    return isPrivateOrRestrictedIPv4(ip);
  }
  if (net.isIPv6(ip)) {
    if (allowLocalhostInDev && !isProduction() && (ip === "::1" || ip === "0:0:0:0:0:0:0:1")) {
      return false;
    }
    return isPrivateOrRestrictedIPv6(ip);
  }
  return true; // Not a valid IP, block
}

export interface ValidateUrlOptions {
  allowLocalhostInDev?: boolean;
}

/**
 * Validates a target URL against SSRF threats by parsing protocol and resolving DNS
 * to ensure it does not target private or internal IP ranges.
 */
export async function validateOutboundUrl(
  rawUrl: string,
  options?: ValidateUrlOptions
): Promise<{ isValid: boolean; reason?: string; resolvedIp?: string }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { isValid: false, reason: "Malformed or invalid URL" };
  }

  // Enforce HTTP / HTTPS protocol
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    return { isValid: false, reason: `Unsupported protocol: ${parsedUrl.protocol}` };
  }

  // In production, enforce HTTPS
  if (isProduction() && parsedUrl.protocol !== "https:") {
    return { isValid: false, reason: "HTTPS protocol is strictly required in production" };
  }

  const hostname = parsedUrl.hostname.toLowerCase();

  // Explicit localhost name check
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    if (!options?.allowLocalhostInDev || isProduction()) {
      return { isValid: false, reason: "Connecting to localhost is forbidden" };
    }
    return { isValid: true, resolvedIp: "127.0.0.1" };
  }

  // Check if hostname is directly an IP literal
  if (net.isIP(hostname)) {
    if (net.isIPv4(hostname) && isPrivateOrRestrictedIPv4(hostname)) {
      if (!options?.allowLocalhostInDev || isProduction() || !hostname.startsWith("127.")) {
        return { isValid: false, reason: `Direct IP ${hostname} is in a restricted range` };
      }
    }
    if (net.isIPv6(hostname) && isPrivateOrRestrictedIPv6(hostname)) {
      return { isValid: false, reason: `Direct IPv6 ${hostname} is in a restricted range` };
    }
    return { isValid: true, resolvedIp: hostname };
  }

  // Resolve hostname via DNS
  try {
    const lookupResult = await dns.lookup(hostname, { all: true });
    if (!lookupResult || lookupResult.length === 0) {
      return { isValid: false, reason: `Could not resolve hostname: ${hostname}` };
    }

    for (const record of lookupResult) {
      const { address, family } = record;
      if (family === 4 && isPrivateOrRestrictedIPv4(address)) {
        if (!options?.allowLocalhostInDev || isProduction()) {
          return { isValid: false, reason: `Resolved IP ${address} is in a restricted private/internal range` };
        }
      }
      if (family === 6 && isPrivateOrRestrictedIPv6(address)) {
        return { isValid: false, reason: `Resolved IPv6 ${address} is in a restricted range` };
      }
    }

    return { isValid: true, resolvedIp: lookupResult[0].address };
  } catch (err: any) {
    return { isValid: false, reason: `DNS resolution failed: ${err.message}` };
  }
}

/**
 * Executes a network request bound directly to a DNS-intercepted Agent,
 * guaranteeing that DNS rebinding and redirect bypasses are rejected at socket connect time.
 */
export async function safeFetch(
  rawUrl: string,
  init?: RequestInit,
  options?: ValidateUrlOptions,
  redirectCount: number = 0
): Promise<SafeFetchResponse> {
  if (redirectCount > 3) {
    throw new SSRFProtectionError("Too many redirects (exceeded limit of 3)");
  }

  const validation = await validateOutboundUrl(rawUrl, options);
  if (!validation.isValid) {
    throw new SSRFProtectionError(validation.reason ?? "Outbound request rejected by SSRF guard");
  }

  const parsedUrl = new URL(rawUrl);
  const isHttps = parsedUrl.protocol === "https:";
  const allowLocalhost = Boolean(options?.allowLocalhostInDev && !isProduction());

  const agent = createPinnedAgent(isHttps, allowLocalhost);

  return new Promise<SafeFetchResponse>((resolve, reject) => {
    const transport = isHttps ? https : http;
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};

    if (init?.headers) {
      if (typeof (init.headers as any).forEach === "function") {
        (init.headers as any).forEach((v: string, k: string) => {
          headers[k] = v;
        });
      } else if (typeof init.headers === "object") {
        Object.assign(headers, init.headers);
      }
    }

    const req = transport.request(
      parsedUrl,
      {
        method,
        headers,
        agent,
        timeout: 15000
      },
      async (res) => {
        const statusCode = res.statusCode ?? 500;

        // Manual redirect handling with recursive validation
        if ([301, 302, 303, 307, 308].includes(statusCode)) {
          const location = res.headers.location;
          if (!location) {
            return reject(new SSRFProtectionError("Redirect response received without Location header"));
          }
          const targetUrl = new URL(location, rawUrl).toString();
          res.resume(); // drain response
          try {
            const redirectedResponse = await safeFetch(targetUrl, init, options, redirectCount + 1);
            return resolve(redirectedResponse);
          } catch (redirectErr) {
            return reject(redirectErr);
          }
        }

        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          const bodyBuffer = Buffer.concat(chunks);
          const responseHeaders = new Headers();
          for (const [key, val] of Object.entries(res.headers)) {
            if (val !== undefined) {
              if (Array.isArray(val)) val.forEach((v) => responseHeaders.append(key, v));
              else responseHeaders.set(key, val);
            }
          }

          const responseObj: SafeFetchResponse = {
            ok: statusCode >= 200 && statusCode < 300,
            status: statusCode,
            statusText: res.statusMessage ?? "",
            headers: responseHeaders,
            text: async () => bodyBuffer.toString("utf8"),
            json: async <T = any>() => JSON.parse(bodyBuffer.toString("utf8")) as T
          };

          resolve(responseObj);
        });
        res.on("error", (err) => reject(err));
      }
    );

    req.on("error", (err) => reject(err));
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("Request timed out after 15 seconds"));
    });

    if (init?.body) {
      if (typeof init.body === "string" || Buffer.isBuffer(init.body)) {
        req.write(init.body);
      }
    }

    req.end();
  });
}
