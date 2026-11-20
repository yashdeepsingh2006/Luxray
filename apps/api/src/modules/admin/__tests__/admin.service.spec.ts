import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PlatformNotification } from '@luxray/shared';
import { testConfig } from '../../../test-support/test-config';
import { EMPTY_REPORT_SNAPSHOT, InMemoryAdminRepository } from '../in-memory-admin.repository';
import type { AdminUserRecord } from '../admin.repository';
import { AdminService } from '../admin.service';

const ADMIN: AdminUserRecord = {
  id: 'usr_admin',
  email: 'admin@example.com',
  createdAt: 1_000,
  disabledAt: null,
  workspaceCount: 2,
};

const MEMBER: AdminUserRecord = {
  id: 'usr_member',
  email: 'member@example.com',
  createdAt: 2_000,
  disabledAt: null,
  workspaceCount: 1,
};

function build(seed: { readonly users?: readonly AdminUserRecord[] } = {}) {
  const repository = new InMemoryAdminRepository({
    users: seed.users ?? [ADMIN, MEMBER],
  });
  const service = new AdminService(
    repository,
    testConfig({ adminEmails: ['admin@example.com'] }),
  );
  return { repository, service };
}

describe('AdminService users', () => {
  it('lists accounts and flags the configured administrator', async () => {
    const { service } = build();

    const result = await service.listUsers({});

    expect(result.total).toBe(2);
    expect(result.users).toEqual([
      expect.objectContaining({ id: 'usr_member', isAdmin: false }),
      expect.objectContaining({ id: 'usr_admin', isAdmin: true }),
    ]);
  });

  it('filters by a literal, case-insensitive email fragment', async () => {
    const { service } = build();

    const result = await service.listUsers({ search: 'MEMBER@' });

    expect(result.total).toBe(1);
    expect(result.users[0]?.email).toBe('member@example.com');
  });

  it('disables and re-enables an account', async () => {
    const { service } = build();

    const disabled = await service.setUserDisabled('usr_admin', 'usr_member', true);
    expect(disabled.user.disabledAt).toEqual(expect.any(Number));

    const enabled = await service.setUserDisabled('usr_admin', 'usr_member', false);
    expect(enabled.user.disabledAt).toBeNull();
  });

  it('refuses to let an administrator disable their own account', async () => {
    const { service } = build();

    await expect(
      service.setUserDisabled('usr_admin', 'usr_admin', true),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('answers 404 for an unknown account', async () => {
    const { service } = build();

    await expect(
      service.setUserDisabled('usr_admin', 'usr_missing', true),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService notifications', () => {
  it('creates a trimmed, active notification', async () => {
    const { service } = build();

    const result = await service.createNotification('usr_admin', {
      title: '  Maintenance window  ',
      body: '  The API restarts at 22:00 UTC.  ',
      tone: 'warning',
    });

    expect(result.notification).toMatchObject({
      id: expect.stringMatching(/^ntf_/),
      title: 'Maintenance window',
      body: 'The API restarts at 22:00 UTC.',
      tone: 'warning',
      isActive: true,
      startsAt: null,
      endsAt: null,
    });
  });

  it('rejects a window whose start is not before its end', async () => {
    const { service } = build();

    await expect(
      service.createNotification('usr_admin', {
        title: 'Bad window',
        body: 'Never shown.',
        tone: 'info',
        startsAt: 2_000,
        endsAt: 1_000,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unknown tone', async () => {
    const { service } = build();

    await expect(
      service.createNotification('usr_admin', {
        title: 'Tone',
        body: 'Body',
        tone: 'shout',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updates only the supplied fields', async () => {
    const { service } = build();
    const created = await service.createNotification('usr_admin', {
      title: 'Original',
      body: 'First body',
      tone: 'info',
    });

    const updated = await service.updateNotification(created.notification.id, {
      isActive: false,
    });

    expect(updated.notification).toMatchObject({
      title: 'Original',
      body: 'First body',
      tone: 'info',
      isActive: false,
    });
  });

  it('validates a merged window on update', async () => {
    const { service } = build();
    const created = await service.createNotification('usr_admin', {
      title: 'Window',
      body: 'Body',
      tone: 'info',
      startsAt: 1_000,
      endsAt: 2_000,
    });

    await expect(
      service.updateNotification(created.notification.id, { endsAt: 500 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('answers 404 when updating or deleting an unknown notification', async () => {
    const { service } = build();

    await expect(
      service.updateNotification('ntf_missing', { title: 'Nope' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.deleteNotification('ntf_missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('deletes an existing notification', async () => {
    const { service } = build();
    const created = await service.createNotification('usr_admin', {
      title: 'Temporary',
      body: 'Body',
      tone: 'critical',
    });

    expect(await service.deleteNotification(created.notification.id)).toEqual({ deleted: true });
    expect((await service.listNotifications()).notifications).toEqual([]);
  });

  it('serves only active notifications inside their window', async () => {
    const now = Date.now();
    const notifications: PlatformNotification[] = [
      {
        id: 'ntf_active',
        title: 'Active',
        body: 'Visible',
        tone: 'success',
        isActive: true,
        startsAt: now - 1_000,
        endsAt: now + 1_000,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'ntf_paused',
        title: 'Paused',
        body: 'Hidden',
        tone: 'info',
        isActive: false,
        startsAt: null,
        endsAt: null,
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'ntf_future',
        title: 'Future',
        body: 'Hidden',
        tone: 'info',
        isActive: true,
        startsAt: now + 60_000,
        endsAt: null,
        createdAt: 3,
        updatedAt: 3,
      },
      {
        id: 'ntf_expired',
        title: 'Expired',
        body: 'Hidden',
        tone: 'info',
        isActive: true,
        startsAt: null,
        endsAt: now - 60_000,
        createdAt: 4,
        updatedAt: 4,
      },
    ];
    const repository = new InMemoryAdminRepository({ notifications });
    const service = new AdminService(
      repository,
      testConfig({ adminEmails: ['admin@example.com'] }),
    );

    const result = await service.listActiveNotifications();

    expect(result.notifications.map((notification) => notification.id)).toEqual(['ntf_active']);
  });
});

describe('AdminService reports', () => {
  it('fills quiet days across the closed range', async () => {
    const { repository, service } = build();
    repository.setReportSnapshot({
      ...EMPTY_REPORT_SNAPSHOT,
      totals: { ...EMPTY_REPORT_SNAPSHOT.totals, tasks: 5, pagesObserved: 12 },
      dailyTasks: [{ date: '2026-01-02', count: 5 }],
      dailyPages: [{ date: '2026-01-01', count: 12 }],
    });

    const from = Date.UTC(2026, 0, 1);
    const to = Date.UTC(2026, 0, 3, 23, 59, 59);

    const report = await service.getBusinessReport({
      from: String(from),
      to: String(to),
    });

    expect(report.range).toEqual({ from, to, days: 3 });
    expect(report.daily).toEqual([
      { date: '2026-01-01', tasks: 0, pages: 12 },
      { date: '2026-01-02', tasks: 5, pages: 0 },
      { date: '2026-01-03', tasks: 0, pages: 0 },
    ]);
    expect(report.totals.tasks).toBe(5);
  });

  it('defaults to the last thirty days', async () => {
    const { service } = build();

    const report = await service.getBusinessReport({});

    expect(report.range.days).toBe(30);
    expect(report.range.to - report.range.from).toBe(29 * 86_400_000);
    expect(report.daily).toHaveLength(30);
  });

  it('rejects a reversed range', async () => {
    const { service } = build();

    await expect(
      service.getBusinessReport({ from: '2000', to: '1000' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a range longer than a year', async () => {
    const { service } = build();
    const from = Date.UTC(2025, 0, 1);
    const to = Date.UTC(2026, 6, 1);

    await expect(
      service.getBusinessReport({ from: String(from), to: String(to) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a malformed timestamp', async () => {
    const { service } = build();

    await expect(service.getBusinessReport({ from: 'yesterday' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
