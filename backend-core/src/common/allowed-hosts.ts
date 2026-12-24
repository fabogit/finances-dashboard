/** The names of this machine, always allowed, as a browser writes them. */
const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** A host, an IPv6 address in square brackets, and an optional port. */
const HOST_HEADER = /^(\[[^\]]*\]|[^:]*)(?::\d*)?$/;

/**
 * Whether a `Host` header names this machine or one of `allowed`, on any port.
 * A page can point its own domain at this machine (DNS rebinding): for the
 * browser it is then the same origin, and only the name it was reached by
 * tells it apart (D-156).
 *
 * Names are compared exactly but for the case: parsing the header as a URL
 * would also accept other spellings, such as `127.1` or `x@localhost`.
 */
export function isAllowedHost(
  header: string | undefined,
  allowed: readonly string[],
): boolean {
  const name = HOST_HEADER.exec(header ?? '')?.[1].toLowerCase();
  return (
    name !== undefined &&
    (LOOPBACK_HOSTS.includes(name) || allowed.includes(name))
  );
}

/**
 * Whether `value` is a host as a browser writes it in `Host`: a name or an IP
 * address in lower case, IPv6 in square brackets, with no scheme, port or
 * path. No wildcard: `*` would turn the check off (D-156).
 */
export function isHostName(value: string): boolean {
  const url = `http://${value}`;
  return (
    !value.includes('*') && URL.canParse(url) && new URL(url).hostname === value
  );
}
