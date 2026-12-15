import 'dotenv/config';
import { initDatabase } from '../db/index.ts';
import { ensureDefaultOrganization } from './auth.ts';
import { seedSchoolRoster50 } from './demoSeed.ts';

async function runSeed() {
  initDatabase();
  const org = await ensureDefaultOrganization();
  const result = await seedSchoolRoster50(org.id, null, 'CLI Seed Script');
  console.log('Seed complete for organization:', org.id, org.name, result);
}

runSeed()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Student seed failed:', err);
    process.exit(1);
  });
