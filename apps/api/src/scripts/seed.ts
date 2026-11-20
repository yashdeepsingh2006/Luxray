import * as crypto from 'node:crypto';
import { loadConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-env';
import { DatabaseService } from '../database/database.service';
import { PostgresIdentityRepository } from '../modules/identity/postgres-identity.repository';
import { PasswordService } from '../modules/identity/password.service';
import { isWorkspaceRole, type WorkspaceRole } from '../modules/identity/domain';

const DEFAULT_EMAIL = 'demo@luxray.local';
const DEFAULT_WORKSPACE_NAME = 'Demo Workspace';

/**
 * Creates a demo user and workspace so a fresh database can be used
 * end-to-end. Idempotent: existing users and memberships are left untouched.
 *
 * Environment:
 *   SEED_EMAIL             (default demo@luxray.local)
 *   SEED_PASSWORD          (default: a random password printed once)
 *   SEED_WORKSPACE_NAME    (default "Demo Workspace", used when creating one)
 *   SEED_WORKSPACE_ID      (optional: join this existing workspace instead)
 *   SEED_ROLE              (owner|admin|member|viewer; default owner when
 *                           creating a workspace, member when joining)
 */
async function main(): Promise<void> {
  loadEnvironment();
  const config = loadConfig();

  if (config.isProduction && process.env.ALLOW_SEED_IN_PRODUCTION !== '1') {
    throw new Error('Refusing to seed a production database. Set ALLOW_SEED_IN_PRODUCTION=1 to override.');
  }

  const email = (process.env.SEED_EMAIL?.trim() || DEFAULT_EMAIL).toLowerCase();
  const workspaceName = process.env.SEED_WORKSPACE_NAME?.trim() || DEFAULT_WORKSPACE_NAME;
  const targetWorkspaceId = process.env.SEED_WORKSPACE_ID?.trim() || null;

  const roleValue = process.env.SEED_ROLE?.trim() || (targetWorkspaceId ? 'member' : 'owner');
  if (!isWorkspaceRole(roleValue)) {
    throw new Error(`SEED_ROLE must be one of owner, admin, member, viewer (received "${roleValue}").`);
  }
  const role: WorkspaceRole = roleValue;

  const suppliedPassword = process.env.SEED_PASSWORD;
  if (suppliedPassword !== undefined && suppliedPassword.length < 8) {
    throw new Error('SEED_PASSWORD must be at least 8 characters.');
  }
  const password = suppliedPassword ?? crypto.randomBytes(18).toString('base64url');

  const db = new DatabaseService(config);

  try {
    await db.migrate();

    const identity = new PostgresIdentityRepository(db);
    const passwords = new PasswordService();

    let user = await identity.findUserByEmail(email);
    const createdUser = user === null;

    if (!user) {
      user = await identity.createUser({
        id: `usr_${crypto.randomUUID()}`,
        email,
        passwordHash: await passwords.hash(password),
        createdAt: Date.now(),
        disabledAt: null,
      });
      console.log(`Created user ${email}.`);
    } else {
      console.log(`User ${email} already exists; password left unchanged.`);
    }

    if (targetWorkspaceId) {
      const workspace = await identity.findWorkspaceById(targetWorkspaceId);
      if (!workspace) {
        throw new Error(`Workspace ${targetWorkspaceId} does not exist.`);
      }

      const existing = await identity.getMembership(targetWorkspaceId, user.id);
      if (existing) {
        console.log(`User is already ${existing.role} in workspace ${workspace.id}.`);
      } else {
        await identity.addMembership({
          workspaceId: workspace.id,
          userId: user.id,
          role,
          createdAt: Date.now(),
        });
        console.log(`Added ${email} to workspace "${workspace.name}" as ${role}.`);
      }
    } else {
      if (role !== 'owner') {
        throw new Error('SEED_ROLE applies only when SEED_WORKSPACE_ID is set.');
      }

      const memberships = await identity.listMembershipsForUser(user.id);

      if (memberships.length === 0) {
        const workspace = await identity.createWorkspace({
          id: `ws_${crypto.randomUUID()}`,
          name: workspaceName,
          createdAt: Date.now(),
        });
        await identity.addMembership({
          workspaceId: workspace.id,
          userId: user.id,
          role: 'owner',
          createdAt: Date.now(),
        });
        console.log(
          `Created workspace "${workspaceName}" (${workspace.id}) with ${email} as owner.`,
        );
      } else {
        for (const membership of memberships) {
          console.log(`Existing workspace ${membership.workspaceId} (role: ${membership.role}).`);
        }
      }
    }

    console.log('\nSeed complete.');
    console.log(`  Email:    ${email}`);
    if (createdUser) {
      console.log(`  Password: ${password}`);
    } else if (suppliedPassword !== undefined) {
      console.log('  Password: unchanged (SEED_PASSWORD is only applied to new users).');
    }
    console.log('\nStart the API with: pnpm --filter @luxray/api start:dev');
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((err: unknown) => {
  console.error(`Seed failed: ${(err as Error).message}`);
  process.exit(1);
});
