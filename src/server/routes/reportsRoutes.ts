import { Router } from 'express';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  classes,
  divisions,
  manualIdVerifications,
  photoVerificationRecords,
  reports,
  students,
  teachers,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  getTeacherAssignedScope,
  requireAuth,
  requireRole,
} from '../auth.ts';
import { logActivity, todayIsoDate } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseEnum,
  parseIsoDate,
  parseOptionalPositiveInt,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth, requireRole('admin', 'teacher'));

function addDays(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

router.get('/summary', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const reportType = req.query.reportType
      ? parseEnum(
          String(req.query.reportType),
          ['daily', 'weekly', 'monthly', 'custom'] as const,
          'reportType'
        )
      : 'daily';
    const baseDate = parseIsoDate(req.query.date, todayIsoDate());
    let startDate = parseIsoDate(req.query.startDate, baseDate);
    let endDate = parseIsoDate(req.query.endDate, baseDate);

    if (reportType === 'daily') {
      startDate = baseDate;
      endDate = baseDate;
    } else if (reportType === 'weekly') {
      startDate = addDays(baseDate, -6);
      endDate = baseDate;
    } else if (reportType === 'monthly') {
      startDate = `${baseDate.slice(0, 7)}-01`;
      endDate = baseDate;
    } else if (startDate > endDate) {
      return res.status(400).json({ error: 'startDate cannot be after endDate' });
    }

    const classIdFilter = parseOptionalPositiveInt(req.query.classId, 'classId');
    const divisionIdFilter = parseOptionalPositiveInt(req.query.divisionId, 'divisionId');
    const studentIdFilter = parseOptionalPositiveInt(req.query.studentId, 'studentId');
    const teacherIdFilter = parseOptionalPositiveInt(req.query.teacherId, 'teacherId');

    let enrolledStudents = await db
      .select({
        id: students.id,
        fullName: students.fullName,
        rollNumber: students.rollNumber,
        studentCode: students.studentCode,
        classId: students.classId,
        className: classes.name,
        divisionId: students.divisionId,
        divisionName: divisions.name,
        isDemo: students.isDemo,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(
        and(eq(students.organizationId, authUser.organizationId), eq(students.isActive, true))
      );

    if (authUser.role === 'teacher') {
      const scope = await getTeacherAssignedScope(authUser.teacherId);
      enrolledStudents = enrolledStudents.filter((s) =>
        scope.assignments.some(
          (a) => a.classId === s.classId && (a.divisionId === null || a.divisionId === s.divisionId)
        )
      );
    } else if (authUser.role === 'student') {
      enrolledStudents = enrolledStudents.filter((s) => s.id === authUser.studentId);
    }

    if (classIdFilter) enrolledStudents = enrolledStudents.filter((s) => s.classId === classIdFilter);
    if (divisionIdFilter) {
      enrolledStudents = enrolledStudents.filter((s) => s.divisionId === divisionIdFilter);
    }
    if (studentIdFilter) {
      enrolledStudents = enrolledStudents.filter((s) => s.id === studentIdFilter);
    }

    const studentIds = enrolledStudents.map((s) => s.id);

    let records: Array<typeof attendanceRecords.$inferSelect> = [];
    let photoVerifs: Array<typeof photoVerificationRecords.$inferSelect> = [];
    let manualVerifs: Array<typeof manualIdVerifications.$inferSelect> = [];

    if (studentIds.length > 0) {
      records = await db
        .select()
        .from(attendanceRecords)
        .where(
          and(
            eq(attendanceRecords.organizationId, authUser.organizationId),
            inArray(attendanceRecords.studentId, studentIds),
            gte(attendanceRecords.attendanceDate, startDate),
            lte(attendanceRecords.attendanceDate, endDate)
          )
        )
        .orderBy(desc(attendanceRecords.attendanceDate));

      if (teacherIdFilter) {
        records = records.filter((r) => r.teacherId === teacherIdFilter);
      }

      photoVerifs = await db
        .select()
        .from(photoVerificationRecords)
        .where(
          and(
            eq(photoVerificationRecords.organizationId, authUser.organizationId),
            inArray(photoVerificationRecords.studentId, studentIds),
            gte(photoVerificationRecords.attendanceDate, startDate),
            lte(photoVerificationRecords.attendanceDate, endDate)
          )
        );

      manualVerifs = await db
        .select()
        .from(manualIdVerifications)
        .where(
          and(
            eq(manualIdVerifications.organizationId, authUser.organizationId),
            inArray(manualIdVerifications.studentId, studentIds),
            gte(manualIdVerifications.attendanceDate, startDate),
            lte(manualIdVerifications.attendanceDate, endDate)
          )
        );

      if (teacherIdFilter) {
        photoVerifs = photoVerifs.filter((v) => v.teacherId === teacherIdFilter);
        manualVerifs = manualVerifs.filter((v) => v.teacherId === teacherIdFilter);
      }
    }

    const totalEnrolled = enrolledStudents.length;
    const presentCount = records.filter((r) => r.status === 'present').length;
    const absentCount = records.filter((r) => r.status === 'absent').length;

    // For single-day reports, notCheckedIn = enrolled - present - absent
    // For multi-day reports, compute unique dates or record-level counts
    const isSingleDay = startDate === endDate;
    const notCheckedInCount = isSingleDay
      ? Math.max(0, totalEnrolled - presentCount - absentCount)
      : records.filter((r) => r.status === 'not_checked_in').length;

    const denominator = isSingleDay ? totalEnrolled : Math.max(records.length, totalEnrolled);
    const attendancePercentage =
      denominator > 0 ? Math.round((presentCount / denominator) * 1000) / 10 : 0;

    const manualVerificationCount = manualVerifs.length;
    const rejectedVerificationCount = photoVerifs.filter(
      (v) => v.verificationResult === 'rejected'
    ).length;
    const photoConfirmedCount = photoVerifs.filter(
      (v) => v.verificationResult === 'confirmed'
    ).length;

    // Build daily trend series from real records
    const byDateMap = new Map<string, { date: string; present: number; absent: number; rejected: number }>();
    for (const r of records) {
      const existing = byDateMap.get(r.attendanceDate) || {
        date: r.attendanceDate,
        present: 0,
        absent: 0,
        rejected: 0,
      };
      if (r.status === 'present') existing.present++;
      if (r.status === 'absent') existing.absent++;
      if (r.verificationStatus === 'rejected') existing.rejected++;
      byDateMap.set(r.attendanceDate, existing);
    }
    const dailyTrend = Array.from(byDateMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date)
    );

    // Class-wise breakdown
    const classBreakdownMap = new Map<
      string,
      { className: string; divisionName: string; enrolled: number; present: number; absent: number }
    >();
    for (const s of enrolledStudents) {
      const key = `${s.classId}:${s.divisionId}`;
      const existing = classBreakdownMap.get(key) || {
        className: s.className,
        divisionName: s.divisionName,
        enrolled: 0,
        present: 0,
        absent: 0,
      };
      existing.enrolled++;
      classBreakdownMap.set(key, existing);
    }
    for (const r of records) {
      const key = `${r.classId}:${r.divisionId}`;
      const entry = classBreakdownMap.get(key);
      if (entry) {
        if (r.status === 'present') entry.present++;
        if (r.status === 'absent') entry.absent++;
      }
    }

    // Teacher-wise activity breakdown
    const allTeachers = await db
      .select({ id: teachers.id, fullName: teachers.fullName, teacherCode: teachers.teacherCode })
      .from(teachers)
      .where(eq(teachers.organizationId, authUser.organizationId));
    const teacherMap = new Map(allTeachers.map((t) => [t.id, t]));

    const teacherActivityMap = new Map<
      number,
      { teacherName: string; teacherCode: string; confirmed: number; manualId: number; rejected: number }
    >();
    for (const r of records) {
      if (!r.teacherId) continue;
      const t = teacherMap.get(r.teacherId);
      if (!t) continue;
      const item = teacherActivityMap.get(t.id) || {
        teacherName: t.fullName,
        teacherCode: t.teacherCode,
        confirmed: 0,
        manualId: 0,
        rejected: 0,
      };
      if (r.status === 'present') item.confirmed++;
      teacherActivityMap.set(t.id, item);
    }
    for (const m of manualVerifs) {
      if (!m.teacherId) continue;
      const t = teacherMap.get(m.teacherId);
      if (!t) continue;
      const item = teacherActivityMap.get(t.id) || {
        teacherName: t.fullName,
        teacherCode: t.teacherCode,
        confirmed: 0,
        manualId: 0,
        rejected: 0,
      };
      item.manualId++;
      teacherActivityMap.set(t.id, item);
    }
    for (const p of photoVerifs) {
      if (!p.teacherId || p.verificationResult !== 'rejected') continue;
      const t = teacherMap.get(p.teacherId);
      if (!t) continue;
      const item = teacherActivityMap.get(t.id) || {
        teacherName: t.fullName,
        teacherCode: t.teacherCode,
        confirmed: 0,
        manualId: 0,
        rejected: 0,
      };
      item.rejected++;
      teacherActivityMap.set(t.id, item);
    }

    const studentLookup = new Map(enrolledStudents.map((s) => [s.id, s]));
    const detailedRows = isSingleDay
      ? enrolledStudents.map((s) => {
          const rec = records.find((r) => r.studentId === s.id);
          return {
            studentId: s.id,
            studentName: s.fullName,
            rollNumber: s.rollNumber,
            className: s.className,
            divisionName: s.divisionName,
            attendanceDate: startDate,
            status: rec?.status || 'not_checked_in',
            checkInTime: rec?.checkInTime || null,
            verificationMethod: rec?.verificationMethod || 'manual_register',
            verificationStatus: rec?.verificationStatus || 'none',
          };
        })
      : records.map((r) => {
          const s = studentLookup.get(r.studentId);
          return {
            studentId: r.studentId,
            studentName: s?.fullName || 'Student',
            rollNumber: s?.rollNumber || '—',
            className: s?.className || '—',
            divisionName: s?.divisionName || '—',
            attendanceDate: r.attendanceDate,
            status: r.status,
            checkInTime: r.checkInTime,
            verificationMethod: r.verificationMethod || 'manual_register',
            verificationStatus: r.verificationStatus || 'none',
          };
        });

    const sortedClassBreakdown = Array.from(classBreakdownMap.values()).sort(
      (a, b) =>
        a.className.localeCompare(b.className, undefined, { numeric: true }) ||
        a.divisionName.localeCompare(b.divisionName)
    );

    if (isSingleDay) {
      detailedRows.sort(
        (a, b) =>
          a.className.localeCompare(b.className, undefined, { numeric: true }) ||
          a.divisionName.localeCompare(b.divisionName) ||
          a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true })
      );
    }

    res.json({
      range: { startDate, endDate, reportType },
      metrics: {
        totalEnrolled,
        presentCount,
        absentCount,
        notCheckedInCount,
        attendancePercentage,
        photoConfirmedCount,
        manualVerificationCount,
        rejectedVerificationCount,
      },
      dailyTrend,
      classBreakdown: sortedClassBreakdown,
      teacherActivity: Array.from(teacherActivityMap.values()),
      rows: detailedRows,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Reports summary error:', err);
    res.status(500).json({ error: 'Failed to generate attendance report' });
  }
});

router.post('/export-log', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { reportType, title, format, filters } = req.body || {};
    const cleanReportType = sanitizeText(reportType, 40) || 'daily';
    const cleanTitle = sanitizeText(title, 160) || 'Attendance Report';
    const cleanFormat = format
      ? parseEnum(String(format).toLowerCase(), ['csv', 'pdf', 'xlsx', 'json'] as const, 'format')
      : 'csv';

    await db.insert(reports).values({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      reportType: cleanReportType,
      title: cleanTitle,
      format: cleanFormat,
      filters: filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {},
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Report exported',
      entityType: 'report',
      referenceText: `${cleanTitle} (${cleanFormat.toUpperCase()})`,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Report export log error:', err);
    res.status(500).json({ error: 'Failed to record report export' });
  }
});

export default router;
