# DataPilot Firestore Security Specification (Phase 0)

## 1. Data Invariants

1. **Default Deny**: Any path not explicitly listed in `firestore.rules` is denied for both read and write (`match /{document=**} { allow read, write: if false; }`).
2. **Verified Identity**: All reads and writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Trusted Role Resolution (No Client Claims)**: Roles are never read from client payloads or unverified token claims. Admin access requires either the verified bootstrapped owner email (`aritrapatra7278@gmail.com`) or an existing document at `/admins/$(request.auth.uid)`. Non-admin roles (`teacher`, `student`) are resolved from `/memberDirectory/$(request.auth.uid)` written strictly by admins.
4. **Organization & Master Gate Isolation**: Every organization subcollection verifies the parent `/organizations/{orgId}` exists and `orgId` matches the caller's active `memberDirectory` entry (`organizationId`) and the document's `organizationId` field.
5. **Teacher Scope**: Teachers may only read classes, divisions, schedules, students, student photos, QR passes, and attendance records belonging to their assigned `classId` list (and their own teacher/assignment/notification records). Teachers may only create/update attendance sessions, attendance records, and verification records for assigned classes.
6. **Student Scope**: Students may only read their own `userProfiles` document (without `credentials`), their own `students` record, their own `studentPhotos` metadata, their own `studentQrPasses`, their own `attendanceRecords`, and their own `notifications` (where `userId` matches their `memberDirectory.userId`). Students may only update `isRead` (+ `updatedAt`) on their own notifications.
7. **PII & Secret Isolation**:
   - Password hashes (`passwordHash`, `passwordSalt`), reset token hashes, and passkey credentials are stored exclusively in `/userProfiles/{profileId}/credentials/{credId}`, readable/writable strictly by admins (`isAdmin()`). Plaintext passwords are never stored.
   - `authLockouts`, `securityEvents`, `smsSettings`, `smsNotifications`, `googleConnections`, `connectedSpreadsheets`, `importHistory`, `syncHistory`, `systemMeta`, `admins`, and `members` are strictly restricted to admins (with teachers limited to read-only where explicitly needed, never secrets).
   - Raw base64 images are never stored in Firestore; `studentPhotos` and `photoVerifications` store only metadata and Firebase Storage paths.
8. **Strict Schema & No Shadow Fields**: Every create enforces `hasAll(...) && hasOnly(...)`, strict field types, and `.size()` bounds on every string and array. Every update starts with `isValid[Entity](incoming())`, restricts changed keys via `affectedKeys().hasOnly(...)`, and protects immutable fields (`id`, `organizationId`, `createdAt`).
9. **Path Variable Hardening**: Every single-document `get`, `create`, `update`, `delete` validates path IDs with `isValidId()` (`^[a-zA-Z0-9_\\-]+$`, length `<= 128`). `list` operations do not call `isValidId()` on the queried document wildcard and always enforce `resource.data` predicates.
10. **Temporal Integrity**: `createdAt == request.time` on create, `incoming().createdAt == existing().createdAt` on update, and `updatedAt == request.time` on both create and update.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Fail with `PERMISSION_DENIED`)

1. **Unauthenticated Student List**: `GET /organizations/1/students` with `auth: null`.
2. **Unverified Admin Email Spoof**: `GET /organizations/1/students` with `auth: { uid: 'spoof', token: { email: 'aritrapatra7278@gmail.com', email_verified: false } }`.
3. **Self-Assigned Admin Escalation**: Student writes `POST /admins/studentUid` with `{ uid: 'studentUid', email: 's@gmail.com', organizationId: 1, userId: 7, grantedBy: 'self', createdAt: now, updatedAt: now }`.
4. **Role Escalation via UserProfile Update**: Student updates `/userProfiles/7` with `{ role: 'admin', updatedAt: now }`.
5. **Credential Hash Theft**: Student or Teacher reads `GET /userProfiles/6/credentials/auth`.
6. **Cross-Student PII Read**: Student (studentId=1) reads `GET /organizations/1/students/2` (guardianContact, address, email).
7. **Unassigned-Class Attendance Write**: Teacher assigned only to `classId: 1` writes `POST /organizations/1/attendanceRecords/99` for `classId: 2`.
8. **Shadow Field Injection**: Admin creates `/organizations/1/subjects/99` with valid fields plus ghost field `isSystemOverride: true`.
9. **Value Poisoning (Oversized String)**: Admin updates `/organizations/1/subjects/1` with `name: 'A'.repeat(200)` (exceeds `maxLength: 120`).
10. **ID Poisoning (Oversized / Path-Traversal Doc ID)**: Admin creates `/organizations/1/subjects/` with ID `'x'.repeat(200)` or `'../evil'`.
11. **Timestamp Forgery / Immutable `createdAt` Tampering**: Admin creates `/organizations/1/subjects/50` with client-supplied `createdAt` instead of server `request.time`, or updates `createdAt` on an existing document.
12. **Blanket Unscoped List Query**: Student runs `LIST /organizations/1/notifications` without scoping to `where('userId', '==', 7)` (attempting to read admin/faculty `userId == null` or other students' notifications).
