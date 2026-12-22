import { expect, it, vi } from 'vitest';

const dns = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn() }));
vi.mock('node:dns/promises', () => ({ ...dns, default: dns }));
import { validateUrl } from '../../api/_lib/validator';

it.each([
    'http://127.0.0.1/', 'http://127.1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[::127.0.0.1]/',
    'http://[64:ff9b::7f00:1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[ff02::1]/',
    'http://[2002:7f00:1::]/', 'http://[2001::1]/', 'file:///etc/passwd',
])('refuses %s', async url => {
    await expect(validateUrl(url)).rejects.toThrow(/denied|Invalid protocol/);
});

it('allows public addresses', async () => {
    await expect(validateUrl('https://1.1.1.1/')).resolves.toEqual(['1.1.1.1']);
    await expect(validateUrl('https://[2606:4700:4700::1111]/')).resolves.toHaveLength(1);
});

it('refuses a site whose IPv6 address is private even when its IPv4 one is public', async () => {
    dns.resolve4.mockResolvedValue(['1.1.1.1']);
    dns.resolve6.mockResolvedValue(['::ffff:7f00:1']);
    await expect(validateUrl('https://jobs.example/')).rejects.toThrow('denied');
});

it('accepts a site with only one kind of address, and reports one with none', async () => {
    dns.resolve4.mockResolvedValue(['1.1.1.1']);
    dns.resolve6.mockRejectedValue(new Error('ENODATA'));
    await expect(validateUrl('https://jobs.example/')).resolves.toEqual(['1.1.1.1']);
    dns.resolve4.mockRejectedValue(new Error('ENOTFOUND'));
    await expect(validateUrl('https://jobs.example/')).rejects.toThrow('Failed to resolve');
});
