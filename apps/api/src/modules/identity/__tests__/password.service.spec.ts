import { PasswordService } from '../password.service';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes and verifies a password', async () => {
    const hash = await service.hash('correct horse battery staple');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await service.verify('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await service.hash('correct horse battery staple');
    expect(await service.verify('wrong password here', hash)).toBe(false);
  });

  it('produces a unique salt per hash', async () => {
    const a = await service.hash('same-password');
    const b = await service.hash('same-password');
    expect(a).not.toBe(b);
  });

  it('rejects malformed stored hashes without throwing', async () => {
    for (const stored of ['', 'nonsense', 'scrypt$1$2$3', 'scrypt$x$y$z$abc$def']) {
      expect(await service.verify('whatever-password', stored)).toBe(false);
    }
  });

  it('refuses to hash short passwords', async () => {
    await expect(service.hash('short')).rejects.toThrow(/at least 8/);
  });
});
