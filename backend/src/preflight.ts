/** R1 startup guards: refuse to serve with weak secrets or active default/demo accounts (staging/production). */
import { config, isHardened, productionConfigProblems } from './config';
import { prisma } from './lib/prisma';
import { findLegacyAccounts } from './services/legacyAccounts';

export async function preflightProblems(): Promise<string[]> {
  const problems = productionConfigProblems(process.env, config.appEnv);
  if (isHardened) {
    // Both checks at once: this runs before the first request of every new Worker instance is answered.
    const [accounts, demo] = await Promise.all([
      findLegacyAccounts(prisma as any),
      config.appEnv === 'production' ? prisma.user.count({ where: { isActive: true, email: { endsWith: '@example.invalid' } } }) : Promise.resolve(0),
    ]);
    const legacy = accounts.filter((a) => a.risky);
    if (legacy.length) problems.push(`Active legacy default/demo accounts found (${legacy.map((a) => a.username).join(', ')}).`);
    if (demo) problems.push(`${demo} active demo account(s) (@example.invalid) found in production.`);
  }
  return problems;
}
