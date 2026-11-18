/**
 * Marks the CommonJS output as CommonJS.
 *
 * The package root is `"type": "module"`, so `dist-cjs/*.js` would otherwise be
 * loaded as ESM. The nearest package.json wins, and this one is only read by
 * Node's resolver.
 */
import { writeFile } from 'node:fs/promises';

const target = new URL('../dist-cjs/package.json', import.meta.url);
await writeFile(target, `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`);
