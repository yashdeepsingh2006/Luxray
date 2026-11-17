import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { AgentEntity, type AgentEntityProps } from '../domain/agent.entity';
import type { AgentRepository } from '../domain/agent.repository';

@Injectable()
export class FileAgentRepository implements AgentRepository {
  private readonly logger = new Logger(FileAgentRepository.name);
  private readonly filePath: string;
  private readonly agents = new Map<string, AgentEntity>();
  private isLoaded = false;
  private loadPromise: Promise<void> | null = null;
  private writeLock = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.resolve(process.cwd(), 'data', 'agents.json');
  }

  private ensureLoaded(): Promise<void> {
    if (this.isLoaded) return Promise.resolve();

    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
          await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
          let raw = '';
          try {
            raw = await fs.readFile(this.filePath, 'utf-8');
          } catch (err: unknown) {
            const error = err as NodeJS.ErrnoException;
            if (error.code === 'ENOENT') {
              // Check for backup file recovery
              try {
                raw = await fs.readFile(`${this.filePath}.bak`, 'utf-8');
                this.logger.warn(`Recovered agent persistence from backup file ${this.filePath}.bak`);
              } catch {
                this.agents.clear();
                this.isLoaded = true;
                return;
              }
            } else {
              throw error;
            }
          }

          const data = JSON.parse(raw) as AgentEntityProps[];
          this.agents.clear();
          for (const item of data) {
            this.agents.set(item.id, new AgentEntity(item));
          }
        } catch (err: unknown) {
          const error = err as NodeJS.ErrnoException;
          this.logger.error(`Failed to load agents database from ${this.filePath}: ${error.message}`);
        }

        this.isLoaded = true;
      })();
    }

    return this.loadPromise;
  }

  private async persist(): Promise<void> {
    // Chain writes to ensure serialized, atomic operations
    this.writeLock = this.writeLock.then(async () => {
      try {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
        const list = Array.from(this.agents.values()).map((agent) => ({
          id: agent.id,
          workspaceId: agent.workspaceId,
          userId: agent.userId,
          name: agent.name,
          platform: agent.platform,
          arch: agent.arch,
          version: agent.version,
          status: agent.status,
          tokenHash: agent.tokenHash,
          keyPrefix: agent.keyPrefix,
          registeredAt: agent.registeredAt,
          lastConnectedAt: agent.lastConnectedAt,
          lastHeartbeatAt: agent.lastHeartbeatAt,
          revokedAt: agent.revokedAt,
          activeConnectionId: agent.activeConnectionId,
          activeConnectionGeneration: agent.activeConnectionGeneration,
          metadata: agent.metadata,
        }));

        const tempPath = `${this.filePath}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
        const serialized = JSON.stringify(list, null, 2);

        // Atomic write with restricted POSIX mode 0600
        await fs.writeFile(tempPath, serialized, { encoding: 'utf-8', mode: 0o600 });
        // Maintain a backup copy for crash recovery
        await fs.writeFile(`${this.filePath}.bak`, serialized, { encoding: 'utf-8', mode: 0o600 });
        // Atomic replace
        await fs.rename(tempPath, this.filePath);
      } catch (err) {
        this.logger.error(`Failed to persist agents database: ${(err as Error).message}`);
      }
    });

    await this.writeLock;
  }

  public async create(agent: AgentEntity): Promise<AgentEntity> {
    await this.ensureLoaded();
    this.agents.set(agent.id, agent);
    await this.persist();
    return agent;
  }

  public async findById(id: string): Promise<AgentEntity | null> {
    await this.ensureLoaded();
    const entity = this.agents.get(id);
    return entity ?? null;
  }

  public async findByWorkspaceAndId(workspaceId: string, id: string): Promise<AgentEntity | null> {
    await this.ensureLoaded();
    const entity = this.agents.get(id);
    if (!entity || entity.workspaceId !== workspaceId) {
      return null;
    }
    return entity;
  }

  public async findByTokenHash(tokenHash: string): Promise<AgentEntity | null> {
    await this.ensureLoaded();
    for (const agent of this.agents.values()) {
      if (agent.tokenHash === tokenHash) {
        return agent;
      }
    }
    return null;
  }

  public async findByWorkspace(workspaceId: string): Promise<AgentEntity[]> {
    await this.ensureLoaded();
    const result: AgentEntity[] = [];
    for (const agent of this.agents.values()) {
      if (agent.workspaceId === workspaceId) {
        result.push(agent);
      }
    }
    return result;
  }

  public async update(agent: AgentEntity): Promise<AgentEntity> {
    await this.ensureLoaded();
    this.agents.set(agent.id, agent);
    await this.persist();
    return agent;
  }

  public async delete(workspaceId: string, id: string): Promise<boolean> {
    await this.ensureLoaded();
    const agent = this.agents.get(id);
    if (!agent || agent.workspaceId !== workspaceId) {
      return false;
    }
    this.agents.delete(id);
    await this.persist();
    return true;
  }

  public async clear(): Promise<void> {
    this.agents.clear();
    this.isLoaded = true;
    await this.persist();
  }
}
