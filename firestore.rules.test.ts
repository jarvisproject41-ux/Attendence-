import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * DataPilot Firestore Security Rules & Blueprint Verification Suite (Phase 0 / Phase 5)
 * Verifies the "Dirty Dozen" security invariants, blueprint-to-rules synchronicity,
 * and ensures all 31 Firestore collection paths are explicitly guarded.
 *
 * Run with: npx tsx firestore.rules.test.ts
 */

interface BlueprintProperty {
  type: string;
  maxLength?: number;
  minLength?: number;
  enum?: string[];
  pattern?: string;
}

interface BlueprintEntity {
  title: string;
  description: string;
  type: 'object';
  properties: Record<string, BlueprintProperty>;
  required?: string[];
}

interface Blueprint {
  entities: Record<string, BlueprintEntity>;
  firestore: Record<string, { schema: string; description: string }>;
}

const root = process.cwd();
const blueprint = JSON.parse(
  fs.readFileSync(path.join(root, 'firebase-blueprint.json'), 'utf8')
) as Blueprint;
const rulesFile = fs.existsSync(path.join(root, 'firestore.rules'))
  ? path.join(root, 'firestore.rules')
  : path.join(root, 'DRAFT_firestore.rules');
const rules = fs.readFileSync(rulesFile, 'utf8');

function check(name: string, fn: () => void) {
  fn();
  console.log(`PASS: ${name}`);
}

check('1. Rules use rules_version = 2 and start with default-deny catch-all', () => {
  assert.match(rules, /^rules_version = '2';/);
  const defaultDenyIdx = rules.indexOf('match /{document=**}');
  const firstCollectionIdx = rules.indexOf('match /admins/{uid}');
  assert.ok(defaultDenyIdx > 0, 'Missing default-deny catch-all block');
  assert.ok(defaultDenyIdx < firstCollectionIdx, 'Default-deny must precede collection rules');
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

check('2. Every blueprint path has a matching block in firestore.rules', () => {
  const leafSegments = Object.keys(blueprint.firestore).map((p) => {
    const parts = p.split('/').filter(Boolean);
    return `/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  });
  for (const seg of leafSegments) {
    assert.ok(
      rules.includes(`match ${seg} {`),
      `Missing match block for blueprint path segment: ${seg}`
    );
  }
  assert.equal(Object.keys(blueprint.firestore).length, 31);
});

check('3. Dirty Dozen #1 & #2: Unauthenticated and unverified email spoof blocked', () => {
  assert.ok(rules.includes('request.auth != null'));
  assert.ok(rules.includes('request.auth.token.email_verified == true'));
  assert.ok(
    rules.includes("isVerified() && request.auth.token.email.lower() == 'aritrapatra7278@gmail.com'"),
    'Bootstrapped admin email check must require isVerified() and lowercase comparison'
  );
  // Ensure no blanket allow read/list/write: if true; or if isSignedIn();
  assert.doesNotMatch(rules, /allow\s+(read|write|get|list|create|update|delete):\s*if\s+true\s*;/);
  assert.doesNotMatch(
    rules,
    /allow\s+(read|write|get|list|create|update|delete):\s*if\s+isSignedIn\(\)\s*;/
  );
});

check('4. Dirty Dozen #3 & #4: Admin & role escalation blocked', () => {
  const adminsBlock = rules.slice(
    rules.indexOf('match /admins/{uid}'),
    rules.indexOf('match /memberDirectory/{uid}')
  );
  assert.match(adminsBlock, /allow create:[\s\S]*isAdmin\(\)/);
  assert.match(adminsBlock, /allow update:[\s\S]*isAdmin\(\)/);
  assert.match(adminsBlock, /allow delete:[\s\S]*isAdmin\(\)/);

  const profileBlock = rules.slice(
    rules.indexOf('match /userProfiles/{profileId}'),
    rules.indexOf('match /credentials/{credId}')
  );
  assert.ok(
    profileBlock.includes("affectedKeys().hasOnly(['fullName', 'sourceUpdatedAtMs', 'updatedAt'])"),
    'Self-update on userProfiles must only allow fullName and timestamp fields'
  );
  assert.ok(
    !profileBlock.includes("hasOnly(['fullName', 'role'"),
    'Self-update must never include role'
  );
});

check('5. Dirty Dozen #5: Credential hashes strictly admin-only and zero plaintext passwords', () => {
  const credBlock = rules.slice(
    rules.indexOf('match /credentials/{credId}'),
    rules.indexOf('match /authLockouts/{lockoutId}')
  );
  assert.ok(credBlock.includes("credId == 'auth' && isAdmin()"));
  assert.doesNotMatch(credBlock, /isOrgStudent|isOrgTeacher|request\.auth\.uid ==/);
  assert.ok(!JSON.stringify(blueprint).includes('"password"'), 'Blueprint must never have plaintext password field');
  assert.ok(!rules.includes("'password'"), 'Rules must never reference plaintext password field');
});

check('6. Dirty Dozen #6: Cross-student PII read blocked on students collection', () => {
  const studentBlock = rules.slice(
    rules.indexOf('match /students/{studentId}'),
    rules.indexOf('match /studentPhotos/{photoId}')
  );
  assert.ok(studentBlock.includes('isOrgStudent(orgId) && resource.data.id == memberDoc().studentId'));
  assert.ok(studentBlock.includes('isOrgTeacher(orgId) && teacherOwnsClass(resource.data.classId)'));
});

check('7. Dirty Dozen #7: Unassigned teacher attendance write blocked', () => {
  const attBlock = rules.slice(
    rules.indexOf('match /attendanceRecords/{recordId}'),
    rules.indexOf('match /photoVerifications/{verifId}')
  );
  assert.ok(attBlock.includes('isOrgTeacher(orgId) && teacherOwnsClass(incoming().classId)'));
  assert.ok(attBlock.includes('isOrgTeacher(orgId) && teacherOwnsClass(existing().classId)'));
});

check('8. Dirty Dozen #8: Every entity validator enforces hasAll + hasOnly (no shadow fields)', () => {
  for (const entityName of Object.keys(blueprint.entities)) {
    const fnName = `isValid${entityName}`;
    const idx = rules.indexOf(`function ${fnName}(data)`);
    assert.ok(idx !== -1, `Missing validator helper ${fnName}`);
    const body = rules.slice(idx, rules.indexOf('\n    }', idx));
    assert.ok(body.includes('data.keys().hasAll('), `${fnName} missing hasAll`);
    assert.ok(body.includes('data.keys().hasOnly('), `${fnName} missing hasOnly`);
  }
});

check('9. Dirty Dozen #9: Every update rule begins with isValid[Entity](incoming()) and checks affectedKeys', () => {
  const updateLines = rules.match(/allow update: if [^\n]+/g) || [];
  assert.ok(updateLines.length >= 25, `Expected >= 25 update rules, got ${updateLines.length}`);
  for (const line of updateLines) {
    assert.match(line, /^allow update: if isValid[A-Za-z]+\(incoming\(\)\)/, `Update rule missing leading validator: ${line}`);
  }
});

check('10. Dirty Dozen #10: Path variable hardening via isValidId / isNumericId', () => {
  assert.ok(rules.includes("id.matches('^[a-zA-Z0-9_\\\\-]+$')"));
  assert.ok(rules.includes("id.matches('^[1-9][0-9]*$')"));
});

check('11. Dirty Dozen #11: Temporal integrity via request.time on create & immutable createdAt on update', () => {
  assert.ok(rules.includes('incoming().createdAt == request.time && incoming().updatedAt == request.time'));
  assert.ok(rules.includes('incoming().createdAt == existing().createdAt && incoming().updatedAt == request.time'));
});

check('12. Dirty Dozen #12: Notifications list scopes students to own userId (never org-wide null)', () => {
  const notifBlock = rules.slice(
    rules.indexOf('match /notifications/{notifId}'),
    rules.indexOf('match /securityEvents/{eventId}')
  );
  assert.ok(notifBlock.includes('(isOrgStudent(orgId) && resource.data.userId == memberDoc().userId)'));
  assert.ok(notifBlock.includes("affectedKeys().hasOnly(['isRead', 'updatedAt'])"));
});

check('13. No raw base64 imageData/livePhotoData fields in Firestore schema', () => {
  assert.ok(!rules.includes("'imageData'"), 'studentPhotos must not store raw imageData in Firestore');
  assert.ok(!rules.includes("'livePhotoData'"), 'photoVerifications must not store raw livePhotoData in Firestore');
});

console.log('\nALL FIRESTORE SECURITY SPEC CHECKS PASSED!');
