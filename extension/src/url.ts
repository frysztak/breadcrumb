const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

/** Normalises the configured instance without changing its path prefix. */
export function normalizeInstanceBaseUrl(value: string): string {
  const parsed = new URL(value.trim());
  if (!HTTP_PROTOCOLS.has(parsed.protocol)) {
    throw new Error("instance URL must use http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("instance URL must not contain credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error("instance URL must not contain a query or fragment");
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function isCapturableUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return HTTP_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

/** Returns the exact host pattern requested by Options for this instance. */
export function hostPermissionPattern(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  return `${parsed.protocol}//${parsed.host}/*`;
}

/** Resolves an API/web path underneath a configured reverse-proxy prefix. */
export function instancePath(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(path.replace(/^\/+/, ""), base).toString();
}
