import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { FileAgentRepository } from '../storage/file-agent.repository';
import { AgentEntity } from '../domain/agent.entity';

describe('FileAgentRepository Persistence & Recovery', () => {
  let tempDir: string;
  let dbFilePath: string;
  let repository: FileAgentRepository;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'luxray-file-repo-test-'));
    dbFilePath = path.join(tempDir, 'agents.json');
    repository = new FileAgentRepository(dbFilePath);
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('should serialize concurrent writes without corruption', async () => {
    const promises: Promise<AgentEntity>[] = [];
    for (let i = 0; i < 10; i++) {
      const entity = new AgentEntity({
        id: `agent_concurrent_${i}`,
        workspaceId: 'ws_concurrent',
        userId: 'usr_test',
        name: `Agent ${i}`,
        platform: 'linux',
        arch: 'x64',
        version: '0.1.0',
        status: 'REGISTERED',
        tokenHash: `hash_${i}`,
        keyPrefix: `prefix_${i}`,
        registeredAt: Date.now(),
      });
      promises.push(repository.create(entity));
    }

    await Promise.all(promises);

    const list = await repository.findByWorkspace('ws_concurrent');
    expect(list.length).toBe(10);

    // Verify raw file on disk is valid JSON
    const raw = await fs.readFile(dbFilePath, 'utf-8');
    const parsed = JSON.parse(raw);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBe(10);
  });

  it('should recover state from backup file if primary file is deleted or corrupted', async () => {
    const entity = new AgentEntity({
      id: 'agent_recover_1',
      workspaceId: 'ws_recovery',
      userId: 'usr_test',
      name: 'Recovery Device',
      platform: 'darwin',
      arch: 'arm64',
      version: '0.1.0',
      status: 'REGISTERED',
      tokenHash: 'hash_recover',
      keyPrefix: 'prefix_recover',
      registeredAt: Date.now(),
    });

    await repository.create(entity);

    // Verify .bak file was created
    const bakPath = `${dbFilePath}.bak`;
    const bakExists = await fs.stat(bakPath).then(() => true).catch(() => false);
    expect(bakExists).toBe(true);

    // Corrupt primary file
    await fs.unlink(dbFilePath);

    // Create a new repository instance pointing to the directory
    const newRepo = new FileAgentRepository(dbFilePath);
    const recovered = await newRepo.findById('agent_recover_1');
    expect(recovered).toBeDefined();
    expect(recovered?.id).toBe('agent_recover_1');
    expect(recovered?.name).toBe('Recovery Device');
  });
});
