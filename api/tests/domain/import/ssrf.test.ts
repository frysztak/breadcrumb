import { describe, expect, it } from "vitest";

import {
  assertPublicHost,
  isPrivateAddress,
  isPrivateIpv4,
  isPrivateIpv6,
} from "../../../src/domain/import/ssrf.js";
import { PermanentError } from "../../../src/jobs/retry.js";

describe("isPrivateIpv4", () => {
  it("classifies forbidden IPv4 ranges, including their boundaries", () => {
    const addresses = [
      "0.0.0.0",
      "10.0.0.1",
      "10.255.255.255",
      "127.0.0.1",
      "127.8.8.8",
      "169.254.1.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "192.168.255.255",
      "100.64.0.1",
      "100.127.255.255",
      "192.0.0.8",
      "192.0.2.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "239.255.255.255",
      "255.255.255.255",
    ];
    for (const ip of addresses) {
      expect(isPrivateIpv4(ip), ip).toBe(true);
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it("accepts public IPv4 addresses adjacent to forbidden ranges", () => {
    const addresses = [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "172.32.0.1",
      "100.128.0.1",
      "192.0.1.1",
    ];
    for (const ip of addresses) {
      expect(isPrivateIpv4(ip), ip).toBe(false);
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("treats garbage as not-a-v4 (falls through to the refuse-everything path)", () => {
    expect(isPrivateIpv4("999.1.1.1")).toBe(false);
  });
});

describe("isPrivateIpv6", () => {
  it("classifies forbidden IPv6 and private IPv4-mapped forms", () => {
    const addresses = [
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "febf::1",
      "ff02::1",
      "2001:db8::1",
      "64:ff9b::808:808",
      "::ffff:10.0.0.1",
      "::ffff:127.0.0.1",
      "::ffff:192.168.1.1",
      "::10.0.0.1",
    ];
    for (const ip of addresses) {
      expect(isPrivateIpv6(ip), ip).toBe(true);
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it("accepts globally routable IPv6 and mapped public IPv4", () => {
    const addresses = [
      "2606:4700::1111",
      "2001:4860:4860::8888",
      "::ffff:8.8.8.8",
      "2a00:1450:4001:82f::200e",
    ];
    for (const ip of addresses) {
      expect(isPrivateIpv6(ip), ip).toBe(false);
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});

describe("assertPublicHost", () => {
  it("refuses a literal private IP with a PermanentError (user-facing key)", async () => {
    const err = await assertPublicHost("127.0.0.1").catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as PermanentError).userMessage?.key).toBe(
      "inbox:error.addressNotAllowed",
    );
  });

  it("refuses IPv6 loopback", async () => {
    await expect(assertPublicHost("::1")).rejects.toBeInstanceOf(
      PermanentError,
    );
  });

  it("accepts a literal public IP without resolving", async () => {
    await expect(assertPublicHost("8.8.8.8")).resolves.toMatchObject({
      addresses: [{ address: "8.8.8.8" }],
    });
  });
});
