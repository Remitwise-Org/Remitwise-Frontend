jest.mock('node:dns', () => ({
  promises: { lookup: jest.fn() },
}));

import { promises as dns } from 'node:dns';
import { BadRequestException } from '@nestjs/common';
import { isPublicAddress, resolveSafeCallbackUrl } from './url-safety';

const lookup = dns.lookup as jest.Mock;

describe('webhook URL safety', () => {
  beforeEach(() => {
    lookup.mockReset();
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ])('rejects non-public address %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it('accepts public IPv4 and global-unicast IPv6 addresses', () => {
    expect(isPublicAddress('1.1.1.1')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
  });

  it('requires HTTPS outside development', async () => {
    const previousEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      await expect(
        resolveSafeCallbackUrl('http://example.com/hook'),
      ).rejects.toThrow(BadRequestException);
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      if (previousEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnvironment;
    }
  });

  it('allows HTTP only in development while retaining address checks', async () => {
    const previousEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';

    try {
      const target = await resolveSafeCallbackUrl(
        'http://hooks.example.com/path',
      );
      expect(target.url.protocol).toBe('http:');

      lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
      await expect(
        resolveSafeCallbackUrl('http://hooks.example.com/path'),
      ).rejects.toThrow('public IP addresses');
    } finally {
      if (previousEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousEnvironment;
    }
  });

  it('rejects DNS answers containing any private address', async () => {
    lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);

    await expect(
      resolveSafeCallbackUrl('https://hooks.example.com'),
    ).rejects.toThrow('public IP addresses');
  });

  it('returns a resolved public address for delivery pinning', async () => {
    const target = await resolveSafeCallbackUrl(
      'https://hooks.example.com/path',
    );

    expect(target.url.href).toBe('https://hooks.example.com/path');
    expect(target.address).toBe('93.184.216.34');
    expect(target.family).toBe(4);
    expect(lookup).toHaveBeenCalledWith('hooks.example.com', {
      all: true,
      verbatim: true,
    });
  });
});
