import { Router } from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  classSchedules,
  classes,
  divisions,
  students,
  teachers,
} from '../../db/schema.ts';
import {
  type AuthRequest,
  getTeacherAssignedScope,
  requireAuth,
  requireRole,
} from '../auth.ts';
import { logActivity } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseBoundedInt,
  parseOptionalPositiveInt,
  parsePositiveInt,
  parseRequiredText,
  parseTimeHHMM,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

function timesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA < endB && startB < endA;
}

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classIdFilter = parseOptionalPositiveInt(req.query.classId, 'classId');
    const divisionIdFilter = parseOptionalPositiveInt(req.query.divisionId, 'divisionId');
    const weekdayFilter =
      req.query.weekday !== undefined && req.query.weekday !== ''
        ? parseBoundedInt(req.query.weekday, 0, 6, 0, 'weekday')
        : null;
    const teacherIdFilter = parseOptionalPositiveInt(req.query.teacherId, 'teacherId');

    const rows = await db
      .select({
        id: classSchedules.id,
        classId: classSchedules.classId,
        className: classes.name,
        divisionId: classSchedules.divisionId,
        divisionName: divisions.name,
        subjectName: classSchedules.subjectName,
        teacherId: classSchedules.teacherId,
        teacherName: teachers.fullName,
        weekday: classSchedules.weekday,
        startTime: classSchedules.startTime,
        endTime: classSchedules.endTime,
        roomNumber: classSchedules.roomNumber,
        isDemo: classSchedules.isDemo,
        createdAt: classSchedules.createdAt,
      })
      .from(classSchedules)
      .innerJoin(classes, eq(classSchedules.classId, classes.id))
      .innerJoin(divisions, eq(classSchedules.divisionId, divisions.id))
      .innerJoin(teachers, eq(classSchedules.teacherId, teachers.id))
      .where(eq(classSchedules.organizationId, authUser.organizationId))
      .orderBy(asc(classSchedules.weekday), asc(classSchedules.startTime));

    let filtered = rows;

    if (authUser.role === 'teacher') {
      const scope = await getTeacherAssignedScope(authUser.teacherId);
      filtered = filtered.filter(
        (r) =>
          r.teacherId === authUser.teacherId ||
          scope.assignments.some(
            (a) => a.classId === r.classId && (a.divisionId === null || a.divisionId === r.divisionId)
          )
      );
    } else if (authUser.role === 'student') {
      if (!authUser.studentId) return res.json({ schedules: [] });
      const [stu] = await db
        .select()
        .from(students)
        .where(eq(students.id, authUser.studentId))
        .limit(1);
      if (!stu) return res.json({ schedules: [] });
      filtered = filtered.filter((r) => r.classId === stu.classId && r.divisionId === stu.divisionId);
    }

    if (classIdFilter) filtered = filtered.filter((r) => r.classId === classIdFilter);
    if (divisionIdFilter) filtered = filtered.filter((r) => r.divisionId === divisionIdFilter);
    if (weekdayFilter !== null && !Number.isNaN(weekdayFilter)) {
      filtered = filtered.filter((r) => r.weekday === weekdayFilter);
    }
    if (teacherIdFilter) filtered = filtered.filter((r) => r.teacherId === teacherIdFilter);

    res.json({ schedules: filtered });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get schedules error:', err);
    res.status(500).json({ error: 'Failed to load class schedule' });
  }
});

router.post('/', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const {
      classId,
      divisionId,
      subjectName,
      teacherId,
      weekday,
      startTime,
      endTime,
      roomNumber,
    } = req.body || {};

    if (weekday === undefined || weekday === null || weekday === '') {
      return res.status(400).json({ error: 'Weekday is required' });
    }
    const parsedClassId = parsePositiveInt(classId, 'class ID');
    const parsedDivisionId = parsePositiveInt(divisionId, 'division ID');
    const parsedTeacherId = parsePositiveInt(teacherId, 'teacher ID');
    const cleanSubject = parseRequiredText(subjectName, 'Subject name', 80);
    const validWeekday = parseBoundedInt(weekday, 0, 6, 0, 'Weekday');
    const validStart = parseTimeHHMM(startTime, 'Start time');
    const validEnd = parseTimeHHMM(endTime, 'End time');
    const cleanRoom = sanitizeText(roomNumber, 40);

    if (validStart >= validEnd) {
      return res.status(400).json({ error: 'End time must be after start time' });
    }

    const [div] = await db
      .select({ id: divisions.id })
      .from(divisions)
      .where(
        and(
          eq(divisions.id, parsedDivisionId),
          eq(divisions.classId, parsedClassId),
          eq(divisions.organizationId, authUser.organizationId)
        )
      )
      .limit(1);
    if (!div) {
      return res.status(404).json({ error: 'Selected class or division not found' });
    }

    const [teacher] = await db
      .select({ id: teachers.id })
      .from(teachers)
      .where(and(eq(teachers.id, parsedTeacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);
    if (!teacher) {
      return res.status(404).json({ error: 'Selected teacher not found' });
    }

    const existingDay = await db
      .select()
      .from(classSchedules)
      .where(
        and(
          eq(classSchedules.organizationId, authUser.organizationId),
          eq(classSchedules.weekday, validWeekday)
        )
      );

    for (const entry of existingDay) {
      if (timesOverlap(validStart, validEnd, entry.startTime, entry.endTime)) {
        if (entry.classId === parsedClassId && entry.divisionId === parsedDivisionId) {
          return res.status(409).json({
            error: `Class schedule conflict: This class/division already has ${entry.subjectName} from ${entry.startTime} to ${entry.endTime}.`,
          });
        }
        if (entry.teacherId === parsedTeacherId) {
          return res.status(409).json({
            error: `Teacher schedule conflict: Selected teacher is already assigned from ${entry.startTime} to ${entry.endTime}.`,
          });
        }
      }
    }

    const [created] = await db
      .insert(classSchedules)
      .values({
        organizationId: authUser.organizationId,
        classId: parsedClassId,
        divisionId: parsedDivisionId,
        subjectName: cleanSubject,
        teacherId: parsedTeacherId,
        weekday: validWeekday,
        startTime: validStart,
        endTime: validEnd,
        roomNumber: cleanRoom,
        isDemo: false,
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Timetable entry created',
      entityType: 'schedule',
      entityId: created.id,
      referenceText: `${created.subjectName} (${created.startTime}-${created.endTime})`,
      result: 'Success',
    });

    res.status(201).json({ schedule: created });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Create schedule error:', err);
    res.status(500).json({ error: 'Failed to create timetable entry' });
  }
});

router.patch('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const scheduleId = parsePositiveInt(req.params.id, 'schedule ID');
    const { classId, divisionId, subjectName, teacherId, weekday, startTime, endTime, roomNumber } =
      req.body || {};

    const [existing] = await db
      .select()
      .from(classSchedules)
      .where(
        and(eq(classSchedules.id, scheduleId), eq(classSchedules.organizationId, authUser.organizationId))
      )
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Schedule entry not found' });

    const nextClassId =
      classId !== undefined ? parsePositiveInt(classId, 'class ID') : existing.classId;
    const nextDivId =
      divisionId !== undefined ? parsePositiveInt(divisionId, 'division ID') : existing.divisionId;
    const nextTeacherId =
      teacherId !== undefined ? parsePositiveInt(teacherId, 'teacher ID') : existing.teacherId;
    const nextWeekday =
      weekday !== undefined ? parseBoundedInt(weekday, 0, 6, existing.weekday, 'Weekday') : existing.weekday;
    const nextStart = startTime !== undefined ? parseTimeHHMM(startTime, 'Start time') : existing.startTime;
    const nextEnd = endTime !== undefined ? parseTimeHHMM(endTime, 'End time') : existing.endTime;

    if (nextStart >= nextEnd) {
      return res.status(400).json({ error: 'End time must be after start time' });
    }

    const [div] = await db
      .select({ id: divisions.id })
      .from(divisions)
      .where(
        and(
          eq(divisions.id, nextDivId),
          eq(divisions.classId, nextClassId),
          eq(divisions.organizationId, authUser.organizationId)
        )
      )
      .limit(1);
    if (!div) {
      return res.status(404).json({ error: 'Selected class or division not found' });
    }

    const [teacher] = await db
      .select({ id: teachers.id })
      .from(teachers)
      .where(and(eq(teachers.id, nextTeacherId), eq(teachers.organizationId, authUser.organizationId)))
      .limit(1);
    if (!teacher) {
      return res.status(404).json({ error: 'Selected teacher not found' });
    }

    const existingDay = await db
      .select()
      .from(classSchedules)
      .where(
        and(
          eq(classSchedules.organizationId, authUser.organizationId),
          eq(classSchedules.weekday, nextWeekday)
        )
      );

    for (const entry of existingDay) {
      if (entry.id === scheduleId) continue;
      if (timesOverlap(nextStart, nextEnd, entry.startTime, entry.endTime)) {
        if (entry.classId === nextClassId && entry.divisionId === nextDivId) {
          return res.status(409).json({
            error: `Class schedule conflict with ${entry.subjectName} (${entry.startTime}-${entry.endTime}).`,
          });
        }
        if (entry.teacherId === nextTeacherId) {
          return res.status(409).json({
            error: `Teacher schedule conflict (${entry.startTime}-${entry.endTime}).`,
          });
        }
      }
    }

    const [updated] = await db
      .update(classSchedules)
      .set({
        classId: nextClassId,
        divisionId: nextDivId,
        subjectName:
          subjectName !== undefined
            ? parseRequiredText(subjectName, 'Subject name', 80)
            : existing.subjectName,
        teacherId: nextTeacherId,
        weekday: nextWeekday,
        startTime: nextStart,
        endTime: nextEnd,
        roomNumber:
          roomNumber !== undefined ? sanitizeText(roomNumber, 40) : existing.roomNumber,
      })
      .where(eq(classSchedules.id, scheduleId))
      .returning();

    res.json({ schedule: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update schedule error:', err);
    res.status(500).json({ error: 'Failed to update timetable entry' });
  }
});

router.delete('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const scheduleId = parsePositiveInt(req.params.id, 'schedule ID');
    const [deleted] = await db
      .delete(classSchedules)
      .where(
        and(eq(classSchedules.id, scheduleId), eq(classSchedules.organizationId, authUser.organizationId))
      )
      .returning();
    if (!deleted) return res.status(404).json({ error: 'Schedule entry not found' });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Timetable entry deleted',
      entityType: 'schedule',
      entityId: scheduleId,
      referenceText: `${deleted.subjectName} (${deleted.startTime}-${deleted.endTime})`,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete schedule error:', err);
    res.status(500).json({ error: 'Failed to delete timetable entry' });
  }
});

export default router;
