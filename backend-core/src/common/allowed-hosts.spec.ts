import { isAllowedHost } from './allowed-hosts.js';

describe('isAllowedHost', () => {
  it.each([
    'localhost',
    'localhost:3000',
    'LocalHost:3000',
    '127.0.0.1',
    '127.0.0.1:3999',
    '[::1]',
    '[::1]:3000',
  ])('should accept %s, this machine', (host) => {
    expect(isAllowedHost(host, [])).toBe(true);
  });

  it.each([
    undefined,
    '',
    ':3000',
    'evil.example',
    'evil.example:3000',
    'localhost.evil.example',
    'evil-localhost',
    // The names of this machine as nobody writes them: compared exactly
    'localhost.',
    '127.1',
    '2130706433',
    '0.0.0.0:3000',
    '::1',
    '[::1',
    '[0:0:0:0:0:0:0:1]',
    // Not a host and a port
    'localhost:3000:80',
    'localhost:port',
    'localhost/evil.example',
    'evil.example@localhost',
    'evil.example, localhost',
    ' localhost',
  ])('should refuse %s', (host) => {
    expect(isAllowedHost(host, [])).toBe(false);
  });

  it('should accept a name of the list, with and without a port', () => {
    const allowed = ['core.lan', '[fd00::1]'];

    expect(isAllowedHost('core.lan', allowed)).toBe(true);
    expect(isAllowedHost('Core.LAN:8080', allowed)).toBe(true);
    expect(isAllowedHost('[FD00::1]:3000', allowed)).toBe(true);
    expect(isAllowedHost('localhost', allowed)).toBe(true);
    expect(isAllowedHost('sub.core.lan', allowed)).toBe(false);
  });
});
