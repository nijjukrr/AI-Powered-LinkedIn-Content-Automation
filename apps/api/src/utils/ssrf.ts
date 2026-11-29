import dns from "node:dns/promises";
import net from "node:net";
import { isProduction } from "../config/env.js";

export class SSRFProtectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SSRFProtectionError";
  }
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
 * Checks if an IPv6 address is loopback, unique local, or link-local.
 */
export function isPrivateOrRestrictedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  // ::1 - Loopback
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;

  // fe80::/10 - Link-local
  if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
    return true;
  }

  // fc00::/7 - Unique Local Address (ULA)
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:127.0.0.1)
  if (normalized.startsWith("::ffff:")) {
    const ipv4 = normalized.slice(7);
    if (net.isIPv4(ipv4)) {
      return isPrivateOrRestrictedIPv4(ipv4);
    }
  }

  return false;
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
 * Executes a fetch request with strict SSRF pre-validation and manual redirect re-checking.
 */
export async function safeFetch(
  rawUrl: string,
  init?: RequestInit,
  options?: ValidateUrlOptions
): Promise<Response> {
  const validation = await validateOutboundUrl(rawUrl, options);
  if (!validation.isValid) {
    throw new SSRFProtectionError(validation.reason ?? "Outbound request rejected by SSRF guard");
  }

  // Fetch with manual redirect handling to prevent redirect-based SSRF bypasses
  const response = await fetch(rawUrl, {
    ...init,
    redirect: "manual"
  });

  // If redirect received (301, 302, 307, 308), re-validate target Location
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get("location");
    if (!location) {
      throw new SSRFProtectionError("Redirect received without Location header");
    }

    // Resolve relative redirects against original URL
    const targetUrl = new URL(location, rawUrl).toString();
    const redirectValidation = await validateOutboundUrl(targetUrl, options);
    if (!redirectValidation.isValid) {
      throw new SSRFProtectionError(`Redirect destination rejected by SSRF guard: ${redirectValidation.reason}`);
    }

    // Follow verified redirect
    return fetch(targetUrl, {
      ...init,
      redirect: "manual"
    });
  }

  return response;
}
