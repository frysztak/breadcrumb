import { describe, expect, it } from "vitest";

import { checkCaptureUrl } from "./url-check";

describe("checkCaptureUrl", () => {
  it("accepts public http(s) URLs", () => {
    expect(checkCaptureUrl("https://example.com/recipe/123")).toBeNull();
    expect(checkCaptureUrl("  http://example.com  ")).toBeNull();
    expect(checkCaptureUrl("https://sub.domain.co.uk/a?b=c#d")).toBeNull();
  });

  it("rejects unparsable input", () => {
    expect(checkCaptureUrl("")).toBe("invalid");
    expect(checkCaptureUrl("not a url")).toBe("invalid");
    expect(checkCaptureUrl("example.com/recipe")).toBe("invalid");
  });

  it("rejects non-http(s) protocols", () => {
    expect(checkCaptureUrl("ftp://example.com/file")).toBe("protocol");
    expect(checkCaptureUrl("file:///etc/passwd")).toBe("protocol");
    expect(checkCaptureUrl("data:text/plain,hi")).toBe("protocol");
    expect(checkCaptureUrl("javascript:alert(1)")).toBe("protocol");
  });

  it("rejects literal private IPv4 ranges", () => {
    expect(checkCaptureUrl("http://127.0.0.1/x")).toBe("private");
    expect(checkCaptureUrl("http://10.0.0.5/x")).toBe("private");
    expect(checkCaptureUrl("http://192.168.1.1/x")).toBe("private");
    expect(checkCaptureUrl("http://172.16.0.1/x")).toBe("private");
    expect(checkCaptureUrl("http://172.31.255.254/x")).toBe("private");
    expect(checkCaptureUrl("http://169.254.0.1/x")).toBe("private");
    expect(checkCaptureUrl("http://100.64.0.1/x")).toBe("private");
    expect(checkCaptureUrl("http://0.0.0.0/x")).toBe("private");
    expect(checkCaptureUrl("http://224.0.0.1/x")).toBe("private");
  });

  it("rejects literal private IPv6", () => {
    expect(checkCaptureUrl("http://[::1]/x")).toBe("private");
    expect(checkCaptureUrl("http://[::ffff:127.0.0.1]/x")).toBe("private");
    expect(checkCaptureUrl("http://[fd00::1]/x")).toBe("private");
    expect(checkCaptureUrl("http://[fe80::1]/x")).toBe("private");
  });

  it("rejects private hostnames", () => {
    expect(checkCaptureUrl("http://localhost/recipe")).toBe("private");
    expect(checkCaptureUrl("http://myprinter.local/")).toBe("private");
  });

  it("accepts public IPs", () => {
    expect(checkCaptureUrl("http://93.184.216.34/x")).toBeNull();
    expect(
      checkCaptureUrl("http://[2606:2800:220:1:248:1893:25c8:1946]/x"),
    ).toBeNull();
  });
});
