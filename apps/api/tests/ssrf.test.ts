import assert from "node:assert/strict";
import { describe, it } from "node:test";
import http from "node:http";
import {
  validateOutboundUrl,
  isPrivateOrRestrictedIPv4,
  isPrivateOrRestrictedIPv6,
  createSsrfSafeLookup,
  safeFetch,
  SSRFProtectionError
} from "../src/utils/ssrf.js";

describe("SSRF & Outbound URL Protection", () => {
  describe("IPv4 Address Filtering", () => {
    it("flags loopback 127.0.0.0/8 as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv4("127.0.0.1"), true);
      assert.equal(isPrivateOrRestrictedIPv4("127.1.2.3"), true);
    });

    it("flags RFC 1918 private ranges as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv4("10.0.0.1"), true);
      assert.equal(isPrivateOrRestrictedIPv4("172.16.0.1"), true);
      assert.equal(isPrivateOrRestrictedIPv4("172.31.255.255"), true);
      assert.equal(isPrivateOrRestrictedIPv4("192.168.1.1"), true);
    });

    it("flags link-local and AWS/cloud metadata address 169.254.169.254 as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv4("169.254.169.254"), true);
      assert.equal(isPrivateOrRestrictedIPv4("169.254.1.1"), true);
    });

    it("allows public IPv4 addresses", () => {
      assert.equal(isPrivateOrRestrictedIPv4("8.8.8.8"), false);
      assert.equal(isPrivateOrRestrictedIPv4("1.1.1.1"), false);
      assert.equal(isPrivateOrRestrictedIPv4("104.244.42.1"), false);
    });
  });

  describe("IPv6 Address Filtering", () => {
    it("flags IPv6 loopback ::1 as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv6("::1"), true);
      assert.equal(isPrivateOrRestrictedIPv6("0:0:0:0:0:0:0:1"), true);
    });

    it("flags unique local fc00::/7 as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv6("fc00::1"), true);
      assert.equal(isPrivateOrRestrictedIPv6("fd12:3456:789a::1"), true);
    });

    it("flags link-local fe80::/10 as restricted", () => {
      assert.equal(isPrivateOrRestrictedIPv6("fe80::1"), true);
    });

    it("flags IPv4-mapped IPv6 pointing to private addresses", () => {
      assert.equal(isPrivateOrRestrictedIPv6("::ffff:127.0.0.1"), true);
      assert.equal(isPrivateOrRestrictedIPv6("::ffff:192.168.1.1"), true);
      assert.equal(isPrivateOrRestrictedIPv6("::ffff:10.0.0.5"), true);
      assert.equal(isPrivateOrRestrictedIPv6("::ffff:169.254.169.254"), true);
      assert.equal(isPrivateOrRestrictedIPv6("::ffff:7f00:1"), true);
    });
  });

  describe("Socket-Level DNS Resolution Pinning (Anti-DNS Rebinding)", () => {
    it("intercepts single-address DNS lookup and aborts if resolved IP is private", (t, done) => {
      const safeLookup = createSsrfSafeLookup(false);
      safeLookup("127.0.0.1", { all: false }, (err, address, family) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes("SSRF blocked"));
        done();
      });
    });

    it("blocks cloud metadata address 169.254.169.254 at socket resolution time", (t, done) => {
      const safeLookup = createSsrfSafeLookup(false);
      safeLookup("169.254.169.254", { all: false }, (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes("SSRF blocked"));
        done();
      });
    });

    it("intercepts multi-address ({ all: true }) lookups used by Node transports", (t, done) => {
      const safeLookup = createSsrfSafeLookup(false);
      // Resolving localhost with all:true returns loopback records [::1, 127.0.0.1]
      safeLookup("localhost", { all: true }, (err, addresses) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes("SSRF blocked"));
        done();
      });
    });

    it("allows multi-address lookup when all resolved records are public", (t, done) => {
      const safeLookup = createSsrfSafeLookup(false);
      // example.com resolves to public IP addresses
      safeLookup("example.com", { all: true }, (err, addresses) => {
        assert.equal(err, null);
        assert.ok(Array.isArray(addresses));
        assert.ok(addresses.length > 0);
        done();
      });
    });
  });

  describe("Outbound URL Validation", () => {
    it("rejects non-HTTP/HTTPS protocols like file://, ftp://, gopher://", async () => {
      const resFile = await validateOutboundUrl("file:///etc/passwd");
      assert.equal(resFile.isValid, false);
      assert.ok(resFile.reason?.includes("Unsupported protocol"));

      const resFtp = await validateOutboundUrl("ftp://example.com/file");
      assert.equal(resFtp.isValid, false);
      assert.ok(resFtp.reason?.includes("Unsupported protocol"));
    });

    it("rejects localhost URLs by default", async () => {
      const res = await validateOutboundUrl("http://localhost:5678/webhook");
      assert.equal(res.isValid, false);
      assert.ok(res.reason?.includes("localhost is forbidden"));
    });

    it("rejects direct private IP URLs", async () => {
      const res = await validateOutboundUrl("http://192.168.1.50:5678/webhook");
      assert.equal(res.isValid, false);
      assert.ok(res.reason?.includes("restricted range"));
    });

    it("rejects cloud metadata direct URL http://169.254.169.254/latest/meta-data", async () => {
      const res = await validateOutboundUrl("http://169.254.169.254/latest/meta-data");
      assert.equal(res.isValid, false);
      assert.ok(res.reason?.includes("restricted range"));
    });

    it("allows valid public HTTPS URLs", async () => {
      const res = await validateOutboundUrl("https://example.com/webhook");
      assert.equal(res.isValid, true);
    });
  });

  describe("safeFetch Guard and Redirect Prevention", () => {
    it("safeFetch immediately throws SSRFProtectionError on private destinations", async () => {
      await assert.rejects(
        async () => {
          await safeFetch("http://127.0.0.1:9999/secret");
        },
        (err: any) => err instanceof SSRFProtectionError
      );

      await assert.rejects(
        async () => {
          await safeFetch("http://169.254.169.254/latest/meta-data");
        },
        (err: any) => err instanceof SSRFProtectionError
      );
    });
  });
});
