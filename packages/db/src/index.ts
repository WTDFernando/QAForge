import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';
export { diffChanges } from './audit';
export { decryptJson, encryptJson } from './crypto';
export { createStorage, LocalDiskDriver, S3Driver, type StorageDriver } from './storage';
export { nextSeq } from './sequence';
export { createPerfFixture } from './perf-fixture';
export { generateProjectToken, hashToken, insertAutomationRun } from './automation';
export { computeReleaseMetrics, latestResults, releaseBugs } from './releases';
export { emitEvent, generateApiToken, generateWebhookSecret, signWebhook, type DomainEvent } from './events';
export { signFileToken, verifyFileToken, type Disposition } from './signed-url';
export { scanBuffer, scanningEnabled, type ScanResult } from './clamav';
export type { FieldChanges } from './audit';

const globalForPrisma = globalThis as unknown as { __qaforgePrisma?: PrismaClient };

/** Process-wide Prisma client (reused across hot reloads in dev). */
export function getPrisma(): PrismaClient {
  if (!globalForPrisma.__qaforgePrisma) {
    globalForPrisma.__qaforgePrisma = new PrismaClient({
      log: process.env.PRISMA_LOG === 'query' ? ['query', 'warn'] : ['warn'],
    });
  }
  return globalForPrisma.__qaforgePrisma;
}
