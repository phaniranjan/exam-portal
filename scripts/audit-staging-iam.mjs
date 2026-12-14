import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createJiti } from 'jiti';

function readArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

const inputFile = readArg('--input-file');
const mode = readArg('--mode') || 'preMutation';
if (mode !== 'preMutation' && mode !== 'postProvision') {
  console.error(`Invalid --mode '${mode}'. Expected preMutation or postProvision.`);
  process.exit(2);
}

const rawJson = inputFile ? readFileSync(inputFile, 'utf8') : readFileSync(0, 'utf8');
const auditInput = JSON.parse(rawJson);

const jiti = createJiti(import.meta.url);
const { auditStagingIamPosture } = jiti(
  path.resolve(process.cwd(), 'src/infrastructure/deployment/gcpIamAudit.ts')
);

const result = auditStagingIamPosture(auditInput, { mode });
if (!result.passed) {
  console.error(`[IAM_AUDIT_FAILED] mode=${result.mode} findings=${result.findings.length}`);
  for (const finding of result.findings) {
    const condSuffix = finding.conditionTitle ? ` condition="${finding.conditionTitle}"` : '';
    console.error(
      `[AUDIT_DRIFT] resource=${finding.resource} role=${finding.role} member=${finding.member}${condSuffix} reason="${finding.reason}"`
    );
  }
  console.error(
    'Explicit manual remediation is required before provisioning will proceed; unwanted IAM bindings are never silently removed.'
  );
  process.exit(1);
}

console.log(
  `[IAM_AUDIT_PASSED] mode=${result.mode} ancestorAuditStatus=${result.ancestorAuditStatus} temporaryExceptions=${result.temporaryExceptions.length} scopeBoundary="${result.scopeBoundary}"`
);
