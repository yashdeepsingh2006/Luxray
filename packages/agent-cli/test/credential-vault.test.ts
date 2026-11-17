import { test, describe, beforeEach, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { CredentialVault, type StoredAgentCredentials } from '../dist/vault/credential-vault.js';

describe('CredentialVault', () => {
  let tempDir: string;
  let tempFilePath: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'luxray-vault-test-'));
    tempFilePath = path.join(tempDir, 'credentials.json');
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
    delete process.env.LUXRAY_AGENT_TOKEN;
    delete process.env.LUXRAY_AGENT_ID;
    delete process.env.LUXRAY_WORKSPACE_ID;
    delete process.env.LUXRAY_CREDENTIALS_PATH;
  });

  test('saves and loads credentials accurately from disk', async () => {
    const creds: StoredAgentCredentials = {
      apiUrl: 'http://localhost:3000',
      wsUrl: 'ws://localhost:3001/v1/agent/socket',
      workspaceId: 'ws_test_123',
      agentId: 'agt_test_456',
      token: 'lux_agt_0123456789abcdef0123456789abcdef',
      name: 'MacBook Pro M3',
      savedAt: new Date().toISOString(),
    };

    const savedPath = await CredentialVault.saveCredentials(creds, tempFilePath);
    assert.equal(savedPath, tempFilePath);

    const loaded = await CredentialVault.loadCredentials(tempFilePath);
    assert.ok(loaded);
    assert.equal(loaded.agentId, creds.agentId);
    assert.equal(loaded.token, creds.token);
    assert.equal(loaded.workspaceId, creds.workspaceId);
    assert.equal(loaded.wsUrl, creds.wsUrl);
    assert.equal(loaded.name, creds.name);
  });

  test('returns null when file does not exist', async () => {
    const loaded = await CredentialVault.loadCredentials(path.join(tempDir, 'non-existent.json'));
    assert.equal(loaded, null);
  });

  test('clears credentials successfully', async () => {
    const creds: StoredAgentCredentials = {
      apiUrl: 'http://localhost:3000',
      wsUrl: 'ws://localhost:3001/v1/agent/socket',
      workspaceId: 'ws_test_123',
      agentId: 'agt_test_456',
      token: 'lux_agt_token',
      name: 'Test Device',
      savedAt: new Date().toISOString(),
    };

    await CredentialVault.saveCredentials(creds, tempFilePath);
    const cleared = await CredentialVault.clearCredentials(tempFilePath);
    assert.equal(cleared, true);

    const loaded = await CredentialVault.loadCredentials(tempFilePath);
    assert.equal(loaded, null);
  });

  test('prioritizes environment variables when provided', async () => {
    process.env.LUXRAY_AGENT_TOKEN = 'env_token_abc';
    process.env.LUXRAY_AGENT_ID = 'env_agent_123';
    process.env.LUXRAY_WORKSPACE_ID = 'env_ws_456';
    process.env.LUXRAY_WS_URL = 'ws://env-host:3001/v1/agent/socket';

    const loaded = await CredentialVault.loadCredentials(tempFilePath);
    assert.ok(loaded);
    assert.equal(loaded.token, 'env_token_abc');
    assert.equal(loaded.agentId, 'env_agent_123');
    assert.equal(loaded.workspaceId, 'env_ws_456');
    assert.equal(loaded.wsUrl, 'ws://env-host:3001/v1/agent/socket');
  });
});
