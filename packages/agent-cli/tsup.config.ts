import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/bin/luxray-agent.ts',
    'src/index.ts',
    'src/client/*.ts',
    'src/execution/*.ts',
    'src/vault/*.ts',
  ],
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  clean: true,
  dts: true,
  sourcemap: true,
  splitting: false,
  noExternal: [
    '@luxray/capture-worker',
    '@luxray/exploration-worker',
    '@luxray/normalization',
    '@luxray/openapi-generator',
    '@luxray/relationship-discovery',
    '@luxray/schema-inference',
    '@luxray/shared',
    '@luxray/streaming',
  ],
  external: ['ws', 'kafkajs', 'playwright'],
});
