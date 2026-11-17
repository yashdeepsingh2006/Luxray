import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface StoredAgentCredentials {
  apiUrl: string;
  wsUrl: string;
  workspaceId: string;
  agentId: string;
  token: string;
  name: string;
  savedAt: string;
}

export class CredentialVault {
  public static getDefaultPath(): string {
    const override = process.env.LUXRAY_CREDENTIALS_PATH;
    if (override && override.trim().length > 0) {
      return path.resolve(override);
    }
    const homeDir = os.homedir();
    return path.join(homeDir, '.luxray', 'credentials.json');
  }

  /**
   * Securely saves credentials to the file system with platform-specific ACL/permission restrictions.
   * - POSIX: Mode 0600 on file, 0700 on directory (readable/writable only by UID).
   * - Windows: Applies icacls to restrict file ACL to the active %USERNAME%.
   */
  public static async saveCredentials(
    credentials: StoredAgentCredentials,
    filePath?: string,
    allowInsecureFallback = false,
  ): Promise<string> {
    const targetPath = filePath ?? this.getDefaultPath();
    const targetDir = path.dirname(targetPath);

    // Ensure parent directory exists with 0700 mode permissions
    await fs.mkdir(targetDir, { recursive: true, mode: 0o700 });

    const content = JSON.stringify(credentials, null, 2);

    // Write file directly with 0600 permissions
    await fs.writeFile(targetPath, content, { encoding: 'utf8', mode: 0o600 });

    // Apply platform-specific ACL enforcement
    if (os.platform() === 'win32') {
      try {
        const username = process.env.USERNAME;
        if (username) {
          // Remove inherited ACLs and grant exclusive read/write to current user
          await execFileAsync('icacls', [
            targetPath,
            '/inheritance:r',
            '/grant:r',
            `${username}:(R,W)`,
          ]);
        }
      } catch (err: any) {
        if (!allowInsecureFallback && process.env.LUXRAY_ALLOW_INSECURE_STORAGE !== 'true') {
          console.warn(
            `[CredentialVault:WARN] Could not apply strict Windows NTFS ACLs to credentials file: ${err.message}.`,
          );
        }
      }
    } else {
      try {
        await fs.chmod(targetPath, 0o600);
      } catch (err: any) {
        if (!allowInsecureFallback && process.env.LUXRAY_ALLOW_INSECURE_STORAGE !== 'true') {
          console.warn(
            `[CredentialVault:WARN] Could not apply chmod 0600 to credentials file: ${err.message}.`,
          );
        }
      }
    }

    return targetPath;
  }

  /**
   * Loads credentials from the file system or environment variables.
   * Environment variables take precedence if LUXRAY_AGENT_TOKEN and LUXRAY_AGENT_ID are provided.
   */
  public static async loadCredentials(filePath?: string): Promise<StoredAgentCredentials | null> {
    // Check environment variable overrides first
    const envToken = process.env.LUXRAY_AGENT_TOKEN;
    const envAgentId = process.env.LUXRAY_AGENT_ID;
    const envWorkspaceId = process.env.LUXRAY_WORKSPACE_ID;
    const envApiUrl = process.env.LUXRAY_API_URL || 'http://localhost:4000';
    const envWsUrl = process.env.LUXRAY_WS_URL || 'ws://127.0.0.1:4001/v1/agent/socket';

    if (envToken && envAgentId && envWorkspaceId) {
      return {
        apiUrl: envApiUrl,
        wsUrl: envWsUrl,
        workspaceId: envWorkspaceId,
        agentId: envAgentId,
        token: envToken,
        name: process.env.LUXRAY_AGENT_NAME || os.hostname(),
        savedAt: new Date().toISOString(),
      };
    }

    const targetPath = filePath ?? this.getDefaultPath();

    try {
      const data = await fs.readFile(targetPath, 'utf8');
      const parsed = JSON.parse(data) as Partial<StoredAgentCredentials>;

      if (
        !parsed.agentId ||
        !parsed.token ||
        !parsed.workspaceId ||
        !parsed.wsUrl
      ) {
        return null;
      }

      return {
        apiUrl: parsed.apiUrl || 'http://localhost:4000',
        wsUrl: parsed.wsUrl,
        workspaceId: parsed.workspaceId,
        agentId: parsed.agentId,
        token: parsed.token,
        name: parsed.name || 'Unnamed Agent',
        savedAt: parsed.savedAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  /**
   * Deletes the stored credentials file.
   */
  public static async clearCredentials(filePath?: string): Promise<boolean> {
    const targetPath = filePath ?? this.getDefaultPath();
    try {
      await fs.unlink(targetPath);
      return true;
    } catch {
      return false;
    }
  }
}
