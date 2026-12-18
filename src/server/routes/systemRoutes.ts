import { Router } from 'express';
import { and, asc, desc, eq, isNull, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  attendanceRecords,
  brandingSettings,
  classSchedules,
  classes,
  divisions,
  manualIdVerifications,
  notifications,
  organizations,
  photoVerificationRecords,
  students,
  teachers,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole, requireSuperAdmin } from '../auth.ts';
import { seedDemoDataset } from '../demoSeed.ts';
import { logActivity, todayIsoDate } from '../helpers.ts';
import {
  extractVerifiedFirebaseCaller,
  type FirebaseRequest,
  getFirebaseSyncStatus,
  hydrateFromFirestoreIfNeeded,
  migrateExistingSqliteToFirestore,
  syncPendingChangesToFirestore,
} from '../firebase/firestoreSync.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { getRecentSecurityEvents } from '../security/securityEvents.ts';
import {
  parseBoundedInt,
  parsePositiveInt,
  parseRequiredText,
  parseTimeHHMM,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

router.get('/admin-dashboard', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const today = todayIsoDate();
    const todayWeekday = new Date(`${today}T12:00:00Z`).getUTCDay();

    const [orgClasses, orgDivisions, orgTeachers, orgStudents, todayAttendance, photoVerifs, manualVerifs, todaysSchedule, recentLogs] =
      await Promise.all([
        db
          .select()
          .from(classes)
          .where(eq(classes.organizationId, authUser.organizationId))
          .orderBy(asc(classes.name)),
        db
          .select()
          .from(divisions)
          .where(eq(divisions.organizationId, authUser.organizationId))
          .orderBy(asc(divisions.name)),
        db
          .select()
          .from(teachers)
          .where(eq(teachers.organizationId, authUser.organizationId)),
        db
          .select({ id: students.id, classId: students.classId, divisionId: students.divisionId })
          .from(students)
          .where(and(eq(students.organizationId, authUser.organizationId), eq(students.isActive, true))),
        db
          .select({
            classId: attendanceRecords.classId,
            divisionId: attendanceRecords.divisionId,
            status: attendanceRecords.status,
          })
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.organizationId, authUser.organizationId),
              eq(attendanceRecords.attendanceDate, today)
            )
          ),
        db
          .select({ verificationResult: photoVerificationRecords.verificationResult })
          .from(photoVerificationRecords)
          .where(
            and(
              eq(photoVerificationRecords.organizationId, authUser.organizationId),
              eq(photoVerificationRecords.attendanceDate, today)
            )
          ),
        db
          .select({ id: manualIdVerifications.id })
          .from(manualIdVerifications)
          .where(
            and(
              eq(manualIdVerifications.organizationId, authUser.organizationId),
              eq(manualIdVerifications.attendanceDate, today)
            )
          ),
        db
          .select({
            id: classSchedules.id,
            classId: classSchedules.classId,
            className: classes.name,
            divisionId: classSchedules.divisionId,
            divisionName: divisions.name,
            subjectName: classSchedules.subjectName,
            teacherName: teachers.fullName,
            startTime: classSchedules.startTime,
            endTime: classSchedules.endTime,
            roomNumber: classSchedules.roomNumber,
          })
          .from(classSchedules)
          .innerJoin(classes, eq(classSchedules.classId, classes.id))
          .innerJoin(divisions, eq(classSchedules.divisionId, divisions.id))
          .innerJoin(teachers, eq(classSchedules.teacherId, teachers.id))
          .where(
            and(
              eq(classSchedules.organizationId, authUser.organizationId),
              eq(classSchedules.weekday, todayWeekday)
            )
          )
          .orderBy(asc(classSchedules.startTime)),
        db
          .select()
          .from(activityLogs)
          .where(eq(activityLogs.organizationId, authUser.organizationId))
          .orderBy(desc(activityLogs.createdAt))
          .limit(10),
      ]);

    const totalStudents = orgStudents.length;
    const presentToday = todayAttendance.filter((a) => a.status === 'present').length;
    const absentToday = todayAttendance.filter((a) => a.status === 'absent').length;
    const notCheckedInToday = Math.max(0, totalStudents - presentToday - absentToday);
    const attendancePercentage =
      totalStudents > 0 ? Math.round((presentToday / totalStudents) * 1000) / 10 : 0;

    const classOverview = orgClasses
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((cls) => {
        const clsDivs = orgDivisions.filter((d) => d.classId === cls.id);
        const clsStudents = orgStudents.filter((s) => s.classId === cls.id);
        const clsPresent = todayAttendance.filter(
          (a) => a.classId === cls.id && a.status === 'present'
        ).length;
        const clsAbsent = todayAttendance.filter(
          (a) => a.classId === cls.id && a.status === 'absent'
        ).length;
        return {
          id: cls.id,
          name: cls.name,
          academicYear: cls.academicYear,
          firstDivisionId: clsDivs[0]?.id || null,
          divisionCount: clsDivs.length,
          totalStudents: clsStudents.length,
          presentToday: clsPresent,
          absentToday: clsAbsent,
        };
      });

    res.json({
      todayDate: today,
      summary: {
        totalClasses: orgClasses.length,
        totalDivisions: orgDivisions.length,
        totalTeachers: orgTeachers.filter((t) => t.isActive).length,
        totalStudents,
        presentToday,
        absentToday,
        notCheckedInToday,
        attendancePercentage,
        photoVerifiedToday: photoVerifs.filter((v) => v.verificationResult === 'confirmed').length,
        manualIdToday: manualVerifs.length,
      },
      classOverview,
      todaysSchedule,
      recentLogs,
    });
  } catch (err) {
    console.error('Admin dashboard error:', err);
    res.status(500).json({ error: 'Failed to load admin dashboard' });
  }
});

router.get('/activity-logs', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    if (authUser.role === 'student') {
      return res.status(403).json({ error: 'Activity logs are restricted to faculty and admins' });
    }

    const search = sanitizeText(req.query.search, 100).toLowerCase();
    const actionFilter = sanitizeText(req.query.action, 80);
    const resultFilter = sanitizeText(req.query.result, 80);

    let rows = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.organizationId, authUser.organizationId))
      .orderBy(desc(activityLogs.createdAt))
      .limit(200);

    if (authUser.role === 'teacher') {
      rows = rows.filter(
        (r) =>
          r.userId === authUser.id ||
          (authUser.teacherId && r.entityType === 'teacher' && r.entityId === String(authUser.teacherId))
      );
    }

    if (search) {
      rows = rows.filter(
        (r) =>
          r.userName.toLowerCase().includes(search) ||
          r.action.toLowerCase().includes(search) ||
          (r.referenceText || '').toLowerCase().includes(search) ||
          (r.verificationMethod || '').toLowerCase().includes(search)
      );
    }
    if (actionFilter) {
      rows = rows.filter((r) => r.action.toLowerCase().includes(actionFilter.toLowerCase()));
    }
    if (resultFilter) {
      rows = rows.filter((r) => r.result.toLowerCase() === resultFilter.toLowerCase());
    }

    res.json({ logs: rows });
  } catch (err) {
    console.error('Get activity logs error:', err);
    res.status(500).json({ error: 'Failed to fetch activity logs' });
  }
});

router.get('/notifications', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const recipientFilter =
      authUser.role === 'student'
        ? eq(notifications.userId, authUser.id)
        : or(eq(notifications.userId, authUser.id), isNull(notifications.userId));
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.organizationId, authUser.organizationId), recipientFilter))
      .orderBy(desc(notifications.createdAt))
      .limit(100);

    const unreadCount = rows.filter((n) => !n.isRead).length;
    res.json({ notifications: rows, unreadCount });
  } catch (err) {
    console.error('Get notifications error:', err);
    res.status(500).json({ error: 'Failed to load notifications' });
  }
});

router.patch('/notifications/:id/read', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const id = parsePositiveInt(req.params.id, 'notification ID');
    const recipientFilter =
      authUser.role === 'student'
        ? eq(notifications.userId, authUser.id)
        : or(eq(notifications.userId, authUser.id), isNull(notifications.userId));
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.organizationId, authUser.organizationId),
          recipientFilter
        )
      );
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Mark notification read error:', err);
    res.status(500).json({ error: 'Failed to update notification' });
  }
});

router.post('/notifications/read-all', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const recipientFilter =
      authUser.role === 'student'
        ? eq(notifications.userId, authUser.id)
        : or(eq(notifications.userId, authUser.id), isNull(notifications.userId));
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.organizationId, authUser.organizationId), recipientFilter));
    res.json({ ok: true });
  } catch (err) {
    console.error('Mark all notifications read error:', err);
    res.status(500).json({ error: 'Failed to update notifications' });
  }
});

router.get('/settings', async (req: AuthRequest, res) => {
  try {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, req.authUser!.organizationId))
      .limit(1);
    res.json({ organization: org });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

router.patch('/settings', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { name, academicYear, settings } = req.body || {};
    const [current] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, authUser.organizationId))
      .limit(1);
    if (!current) return res.status(404).json({ error: 'Organization not found' });

    const rawSettings =
      settings && typeof settings === 'object' && !Array.isArray(settings)
        ? (settings as Record<string, unknown>)
        : {};

    const mergedSettings = {
      ...current.settings,
      ...(rawSettings.requirePhotoConsent !== undefined
        ? { requirePhotoConsent: Boolean(rawSettings.requirePhotoConsent) }
        : {}),
      ...(rawSettings.allowManualCheckInByTeacher !== undefined
        ? { allowManualCheckInByTeacher: Boolean(rawSettings.allowManualCheckInByTeacher) }
        : {}),
      ...(rawSettings.requirePhotoVerification !== undefined
        ? { requirePhotoVerification: Boolean(rawSettings.requirePhotoVerification) }
        : {}),
      ...(rawSettings.allowManualIdFallback !== undefined
        ? { allowManualIdFallback: Boolean(rawSettings.allowManualIdFallback) }
        : {}),
      ...(rawSettings.allowStudentHistory !== undefined
        ? { allowStudentHistory: Boolean(rawSettings.allowStudentHistory) }
        : {}),
      ...(rawSettings.autoApproveDemoData !== undefined
        ? { autoApproveDemoData: Boolean(rawSettings.autoApproveDemoData) }
        : {}),
      ...(rawSettings.photoRetentionDays !== undefined
        ? {
            photoRetentionDays: parseBoundedInt(
              rawSettings.photoRetentionDays,
              30,
              3650,
              current.settings?.photoRetentionDays || 365,
              'Photo retention days'
            ),
          }
        : {}),
      ...(rawSettings.qrPassExpiryDays !== undefined
        ? {
            qrPassExpiryDays: parseBoundedInt(
              rawSettings.qrPassExpiryDays,
              1,
              1825,
              current.settings?.qrPassExpiryDays || 365,
              'QR pass validity days'
            ),
          }
        : {}),
      ...(rawSettings.defaultCheckInCutoff !== undefined
        ? {
            defaultCheckInCutoff: parseTimeHHMM(
              rawSettings.defaultCheckInCutoff,
              'Default check-in cutoff'
            ),
          }
        : {}),
      ...(current.settings?.registrationLocked
        ? {
            registrationLocked: true,
            ...(current.settings.registrationLockedAt
              ? { registrationLockedAt: current.settings.registrationLockedAt }
              : {}),
          }
        : {}),
    };

    const parsedName =
      name !== undefined ? parseRequiredText(name, 'Organization name', 140) : undefined;
    const now = new Date();
    const [updated] = await db
      .update(organizations)
      .set({
        ...(parsedName !== undefined ? { name: parsedName } : {}),
        ...(academicYear !== undefined
          ? { academicYear: parseRequiredText(academicYear, 'Academic year', 40) }
          : {}),
        settings: mergedSettings,
        updatedAt: now,
      })
      .where(eq(organizations.id, authUser.organizationId))
      .returning();

    if (parsedName !== undefined) {
      await db
        .update(brandingSettings)
        .set({ instituteName: parsedName, updatedByUserId: authUser.id, updatedAt: now })
        .where(eq(brandingSettings.organizationId, authUser.organizationId));
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Settings updated',
      entityType: 'organization',
      entityId: updated.id,
      referenceText: updated.name,
      result: 'Success',
    });

    res.json({ organization: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update settings error:', err);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

router.get('/security-events', requireSuperAdmin, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const limit = parseBoundedInt(req.query.limit, 1, 250, 100, 'limit');
    const events = await getRecentSecurityEvents(authUser.organizationId, limit);
    res.json({ events });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get security events error:', err);
    res.status(500).json({ error: 'Failed to load security events' });
  }
});

router.post('/demo/seed', requireSuperAdmin, sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const result = await seedDemoDataset(
      authUser.organizationId,
      authUser.id,
      authUser.fullName
    );
    res.json({
      ...result,
      message: result.alreadySeeded
        ? 'All 50 sample student records across Class 1–10 are already present in the database.'
        : `Loaded ${result.studentsInserted} complete student records across Class 1–10 (Sections A, B, C).`,
    });
  } catch (err) {
    console.error('Seed roster error:', err);
    res.status(500).json({ error: 'Failed to seed student roster' });
  }
});

router.delete('/demo/clear', requireSuperAdmin, sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    await db
      .delete(classSchedules)
      .where(and(eq(classSchedules.organizationId, authUser.organizationId), eq(classSchedules.isDemo, true)));
    await db
      .delete(students)
      .where(
        and(
          eq(students.organizationId, authUser.organizationId),
          or(eq(students.isDemo, true), eq(students.isSampleRecord, true))
        )
      );
    await db
      .delete(teachers)
      .where(and(eq(teachers.organizationId, authUser.organizationId), eq(teachers.isDemo, true)));
    await db
      .delete(classes)
      .where(and(eq(classes.organizationId, authUser.organizationId), eq(classes.isDemo, true)));

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Sample roster cleared',
      entityType: 'organization',
      entityId: authUser.organizationId,
      referenceText: 'All sample student and class records removed',
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Clear sample roster error:', err);
    res.status(500).json({ error: 'Failed to clear sample records' });
  }
});

router.get('/firebase/status', requireRole('admin'), async (req: AuthRequest, res) => {
  try {
    const probeStorage = req.query.probe === '1';
    const status = await getFirebaseSyncStatus(req as FirebaseRequest, { probeStorage });
    res.json({ status });
  } catch (err) {
    console.error('Firebase status error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Failed to inspect Firebase cloud database status' });
  }
});

router.post(
  '/firebase/sync',
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const authUser = req.authUser!;
      const caller = await extractVerifiedFirebaseCaller(req as FirebaseRequest);
      if (!caller) {
        return res.status(400).json({
          error: 'Please sign in with Google to synchronize data with Firebase Firestore.',
        });
      }

      const sync = await syncPendingChangesToFirestore(caller);
      const migration = await migrateExistingSqliteToFirestore(caller, { recheckStorage: true });
      const status = await getFirebaseSyncStatus(req as FirebaseRequest);

      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'Cloud database synced',
        entityType: 'organization',
        entityId: authUser.organizationId,
        referenceText: `Synced ${sync.synced + migration.synced}, skipped ${migration.skipped}, photos uploaded ${sync.photosUploaded + migration.photosUploaded}`,
        result: sync.failed + migration.failed === 0 && !migration.quotaExceeded ? 'Success' : 'Partial',
      });

      res.json({ ok: true, sync, migration, status });
    } catch (err) {
      console.error('Firebase sync error:', err instanceof Error ? err.message : 'Unknown error');
      res.status(500).json({ error: 'Failed to synchronize with Firebase Firestore' });
    }
  }
);

router.post(
  '/firebase/restore',
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const authUser = req.authUser!;
      const caller = await extractVerifiedFirebaseCaller(req as FirebaseRequest);
      if (!caller) {
        return res.status(400).json({
          error: 'Please sign in with Google to restore data from Firebase Firestore.',
        });
      }

      const hydration = await hydrateFromFirestoreIfNeeded(caller, { force: true });
      if (hydration.error) {
        return res.status(502).json({ error: hydration.error });
      }
      const status = await getFirebaseSyncStatus(req as FirebaseRequest);

      await logActivity({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        userName: authUser.fullName,
        action: 'Cloud database restored',
        entityType: 'organization',
        entityId: authUser.organizationId,
        referenceText: `Restored ${hydration.totalRestored} records from Firebase Firestore`,
        result: 'Success',
      });

      res.json({ ok: true, hydration, status });
    } catch (err) {
      console.error('Firebase restore error:', err instanceof Error ? err.message : 'Unknown error');
      res.status(500).json({ error: 'Failed to restore data from Firebase Firestore' });
    }
  }
);

export default router;
