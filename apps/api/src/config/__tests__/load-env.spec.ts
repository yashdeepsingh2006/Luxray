import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadEnvironment } from '../load-env';

/**
 * Regression for the setup defect: `cp apps/api/.env.example apps/api/.env`
 * is documented, but nothing loaded the file, so every documented command
 * failed unless the caller exported each variable by hand.
 *
 * Each test passes its own env object, so nothing leaks between cases and the
 * real process environment is untouched.
 */
describe('loadEnvironment', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'luxray-env-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeEnv(dir: string, contents: string): string {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, contents, 'utf8');
    return file;
  }

  it('loads .env from the working directory', () => {
    const file = writeEnv(root, 'LUXRAY_TEST_PRIMARY=from-cwd');
    const env: NodeJS.ProcessEnv = {};

    expect(loadEnvironment(root, env)).toBe(file);
    expect(env.LUXRAY_TEST_PRIMARY).toBe('from-cwd');
  });

  it('walks up to the repository root when run from apps/api', () => {
    const repoRoot = path.join(root, 'repo');
    const apiDir = path.join(repoRoot, 'apps', 'api');
    fs.mkdirSync(apiDir, { recursive: true });
    writeEnv(repoRoot, 'LUXRAY_TEST_FALLBACK=from-root');
    const env: NodeJS.ProcessEnv = {};

    expect(loadEnvironment(apiDir, env)).toBe(path.join(repoRoot, '.env'));
    expect(env.LUXRAY_TEST_FALLBACK).toBe('from-root');
  });

  it('prefers LUXRAY_ENV_FILE over the discovered paths', () => {
    writeEnv(root, 'LUXRAY_TEST_PRIMARY=wrong-file');
    const explicit = writeEnv(path.join(root, 'custom'), 'LUXRAY_TEST_EXPLICIT=explicit-file');
    const env: NodeJS.ProcessEnv = { LUXRAY_ENV_FILE: explicit };

    expect(loadEnvironment(root, env)).toBe(explicit);
    expect(env.LUXRAY_TEST_EXPLICIT).toBe('explicit-file');
    expect(env.LUXRAY_TEST_PRIMARY).toBeUndefined();
  });

  it('never overrides variables already present in the environment', () => {
    writeEnv(root, 'LUXRAY_TEST_PRESET=from-file');
    const env: NodeJS.ProcessEnv = { LUXRAY_TEST_PRESET: 'from-shell' };

    loadEnvironment(root, env);

    expect(env.LUXRAY_TEST_PRESET).toBe('from-shell');
  });

  it('parses quoted values and ignores comments', () => {
    writeEnv(root, '# a comment\nLUXRAY_TEST_PRIMARY="two words"\n');
    const env: NodeJS.ProcessEnv = {};

    loadEnvironment(root, env);

    expect(env.LUXRAY_TEST_PRIMARY).toBe('two words');
  });

  it('tolerates a UTF-8 BOM written by Windows editors', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.env'), '\uFEFFLUXRAY_TEST_PRIMARY=bom-safe', 'utf8');
    const env: NodeJS.ProcessEnv = {};

    loadEnvironment(root, env);

    expect(env.LUXRAY_TEST_PRIMARY).toBe('bom-safe');
  });

  it('returns null and mutates nothing when no file exists', () => {
    const env: NodeJS.ProcessEnv = {};

    expect(loadEnvironment(path.join(root, 'empty'), env)).toBeNull();
    expect(env).toEqual({});
  });
});
