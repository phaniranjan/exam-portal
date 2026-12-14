import { createJiti } from 'jiti';
import path from 'node:path';

const requireWorkerVars = process.argv.includes('--require-worker');
const jiti = createJiti(import.meta.url);
const { validateRuntimeConfig } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/config/runtimeConfig.ts')
);

const result = validateRuntimeConfig(process.env, { requireWorkerVars });
console.log(
  JSON.stringify(
    {
      valid: result.valid,
      appEnv: result.appEnv,
      summary: result.summary,
      warnings: result.warnings,
      errors: result.errors,
    },
    null,
    2
  )
);

if (!result.valid) {
  process.exit(1);
}
