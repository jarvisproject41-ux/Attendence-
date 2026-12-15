import { Router } from 'express';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  attendanceRecords,
  classes,
  divisions,
  students,
  subjects,
  teacherAssignments,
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
  parseBoundedInt,
  parseIsoDate,
  parsePositiveInt,
  parseRequiredText,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

router.get('/', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const dateParam = parseIsoDate(req.query.date, todayIsoDate());

    let classRows = await db
      .select()
      .from(classes)
      .where(eq(classes.organizationId, authUser.organizationId))
      .orderBy(asc(classes.name));
    classRows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    let allowedDivisionsByClass: Map<number, number[] | null> | null = null;

    if (authUser.role === 'teacher') {
      const scope = await getTeacherAssignedScope(authUser.teacherId);
      if (scope.classIds.length === 0) {
        return res.json({ classes: [] });
      }
      classRows = classRows.filter((c) => scope.classIds.includes(c.id));
      allowedDivisionsByClass = new Map<number, number[] | null>();
      for (const cls of classRows) {
        const clsAssignments = scope.assignments.filter((a) => a.classId === cls.id);
        const hasAllDivs = clsAssignments.some((a) => a.divisionId === null);
        if (hasAllDivs) {
          allowedDivisionsByClass.set(cls.id, null);
        } else {
          allowedDivisionsByClass.set(
            cls.id,
            Array.from(
              new Set(
                clsAssignments
                  .map((a) => a.divisionId)
                  .filter((d): d is number => d !== null)
              )
            )
          );
        }
      }
    } else if (authUser.role === 'student') {
      if (!authUser.studentId) return res.json({ classes: [] });
      const [stu] = await db
        .select()
        .from(students)
        .where(eq(students.id, authUser.studentId))
        .limit(1);
      if (!stu) return res.json({ classes: [] });
      classRows = classRows.filter((c) => c.id === stu.classId);
      allowedDivisionsByClass = new Map<number, number[] | null>([
        [stu.classId, [stu.divisionId]],
      ]);
    }

    if (classRows.length === 0) {
      return res.json({ classes: [] });
    }

    const classIds = classRows.map((c) => c.id);
    const allDivisions = await db
      .select()
      .from(divisions)
      .where(inArray(divisions.classId, classIds))
      .orderBy(asc(divisions.name));

    const allStudents = await db
      .select({
        id: students.id,
        classId: students.classId,
        divisionId: students.divisionId,
      })
      .from(students)
      .where(
        and(
          eq(students.organizationId, authUser.organizationId),
          inArray(students.classId, classIds),
          eq(students.isActive, true)
        )
      );

    const todayAttendance = await db
      .select({
        classId: attendanceRecords.classId,
        divisionId: attendanceRecords.divisionId,
        status: attendanceRecords.status,
      })
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.organizationId, authUser.organizationId),
          inArray(attendanceRecords.classId, classIds),
          eq(attendanceRecords.attendanceDate, dateParam)
        )
      );

    const assignments = await db
      .select({
        id: teacherAssignments.id,
        classId: teacherAssignments.classId,
        divisionId: teacherAssignments.divisionId,
        isClassTeacher: teacherAssignments.isClassTeacher,
        subjectName: teacherAssignments.subjectName,
        teacherId: teachers.id,
        teacherName: teachers.fullName,
      })
      .from(teacherAssignments)
      .innerJoin(teachers, eq(teacherAssignments.teacherId, teachers.id))
      .where(inArray(teacherAssignments.classId, classIds));

    const enriched = classRows.map((cls) => {
      const allowedDivs = allowedDivisionsByClass ? allowedDivisionsByClass.get(cls.id) : null;
      const clsDivisions = allDivisions
        .filter(
          (d) =>
            d.classId === cls.id &&
            (allowedDivs === null || allowedDivs === undefined || allowedDivs.includes(d.id))
        )
        .map((d) => {
          const divStudents = allStudents.filter((s) => s.divisionId === d.id);
          const divPresent = todayAttendance.filter(
            (a) => a.divisionId === d.id && a.status === 'present'
          ).length;
          return {
            ...d,
            studentCount: divStudents.length,
            presentCount: divPresent,
          };
        });

      const visibleDivIds = new Set(clsDivisions.map((d) => d.id));
      const clsStudents = allStudents.filter(
        (s) => s.classId === cls.id && visibleDivIds.has(s.divisionId)
      );
      const clsPresent = todayAttendance.filter(
        (a) =>
          a.classId === cls.id &&
          visibleDivIds.has(a.divisionId) &&
          a.status === 'present'
      ).length;
      const clsAbsent = todayAttendance.filter(
        (a) =>
          a.classId === cls.id &&
          visibleDivIds.has(a.divisionId) &&
          a.status === 'absent'
      ).length;
      const clsTeachers = assignments.filter(
        (a) =>
          a.classId === cls.id &&
          (a.divisionId === null || visibleDivIds.has(a.divisionId))
      );

      return {
        ...cls,
        divisions: clsDivisions,
        totalStudents: clsStudents.length,
        presentToday: clsPresent,
        absentToday: clsAbsent,
        teachers: clsTeachers,
      };
    });

    res.json({ classes: enriched });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Get classes error:', err);
    res.status(500).json({ error: 'Failed to load classes' });
  }
});

router.post('/', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const { name, academicYear, capacity, description, divisions: divNames } = req.body || {};
    const cleanName = parseRequiredText(name, 'Class name', 80);
    const cleanAcademicYear = sanitizeText(academicYear, 40) || '2026-2027';
    const validCapacity = parseBoundedInt(capacity, 1, 500, 60, 'Class capacity');
    const cleanDescription = sanitizeText(description, 400);

    const [created] = await db
      .insert(classes)
      .values({
        organizationId: authUser.organizationId,
        name: cleanName,
        academicYear: cleanAcademicYear,
        capacity: validCapacity,
        description: cleanDescription,
        isDemo: false,
      })
      .returning();

    const targetDivs =
      Array.isArray(divNames) && divNames.length > 0
        ? Array.from(
            new Set(
              divNames
                .slice(0, 20)
                .map((d: unknown) => sanitizeText(d, 20).toUpperCase())
                .filter(Boolean)
            )
          )
        : ['A'];
    if (targetDivs.length === 0) targetDivs.push('A');

    const createdDivisions = [];
    for (const divName of targetDivs) {
      const [div] = await db
        .insert(divisions)
        .values({
          organizationId: authUser.organizationId,
          classId: created.id,
          name: divName,
          capacity: 40,
        })
        .onConflictDoNothing()
        .returning();
      if (div) createdDivisions.push(div);
    }

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Class created',
      entityType: 'class',
      entityId: created.id,
      referenceText: `${created.name} (${targetDivs.join(', ')})`,
      result: 'Success',
    });

    res.status(201).json({ class: { ...created, divisions: createdDivisions } });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Create class error:', err);
    res.status(500).json({ error: 'Failed to create class' });
  }
});

router.patch('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classId = parsePositiveInt(req.params.id, 'class ID');
    const { name, academicYear, capacity, description } = req.body || {};

    const [updated] = await db
      .update(classes)
      .set({
        ...(name !== undefined ? { name: parseRequiredText(name, 'Class name', 80) } : {}),
        ...(academicYear !== undefined
          ? { academicYear: parseRequiredText(academicYear, 'Academic year', 40) }
          : {}),
        ...(capacity !== undefined
          ? { capacity: parseBoundedInt(capacity, 1, 500, 60, 'Class capacity') }
          : {}),
        ...(description !== undefined ? { description: sanitizeText(description, 400) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(classes.id, classId), eq(classes.organizationId, authUser.organizationId)))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Class not found' });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Class updated',
      entityType: 'class',
      entityId: updated.id,
      referenceText: updated.name,
      result: 'Success',
    });

    res.json({ class: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update class error:', err);
    res.status(500).json({ error: 'Failed to update class' });
  }
});

router.delete('/:id', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classId = parsePositiveInt(req.params.id, 'class ID');

    const [deleted] = await db
      .delete(classes)
      .where(and(eq(classes.id, classId), eq(classes.organizationId, authUser.organizationId)))
      .returning();

    if (!deleted) return res.status(404).json({ error: 'Class not found' });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Class deleted',
      entityType: 'class',
      entityId: classId,
      referenceText: deleted.name,
      result: 'Success',
    });

    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete class error:', err);
    res.status(500).json({ error: 'Failed to delete class' });
  }
});

router.post('/:id/divisions', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const classId = parsePositiveInt(req.params.id, 'class ID');
    const { name, capacity } = req.body || {};
    const cleanDivName = parseRequiredText(name, 'Division name', 20).toUpperCase();
    const validCapacity = parseBoundedInt(capacity, 1, 500, 40, 'Division capacity');

    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, classId), eq(classes.organizationId, authUser.organizationId)))
      .limit(1);
    if (!cls) return res.status(404).json({ error: 'Class not found' });

    const [div] = await db
      .insert(divisions)
      .values({
        organizationId: authUser.organizationId,
        classId,
        name: cleanDivName,
        capacity: validCapacity,
      })
      .returning();

    res.status(201).json({ division: div });
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Create division error:', err);
    res.status(400).json({ error: 'Division already exists or invalid input' });
  }
});

router.patch('/divisions/:divisionId', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const divisionId = parsePositiveInt(req.params.divisionId, 'division ID');
    const { name, capacity } = req.body || {};

    const [updated] = await db
      .update(divisions)
      .set({
        ...(name !== undefined
          ? { name: parseRequiredText(name, 'Division name', 20).toUpperCase() }
          : {}),
        ...(capacity !== undefined
          ? { capacity: parseBoundedInt(capacity, 1, 500, 40, 'Division capacity') }
          : {}),
      })
      .where(
        and(eq(divisions.id, divisionId), eq(divisions.organizationId, authUser.organizationId))
      )
      .returning();

    if (!updated) return res.status(404).json({ error: 'Division not found' });
    res.json({ division: updated });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Update division error:', err);
    res.status(500).json({ error: 'Failed to update division' });
  }
});

router.delete('/divisions/:divisionId', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const divisionId = parsePositiveInt(req.params.divisionId, 'division ID');
    const [deleted] = await db
      .delete(divisions)
      .where(
        and(eq(divisions.id, divisionId), eq(divisions.organizationId, authUser.organizationId))
      )
      .returning();
    if (!deleted) return res.status(404).json({ error: 'Division not found' });
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Delete division error:', err);
    res.status(500).json({ error: 'Failed to delete division' });
  }
});

router.get('/subjects', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(subjects)
      .where(eq(subjects.organizationId, req.authUser!.organizationId))
      .orderBy(asc(subjects.name));
    res.json({ subjects: rows });
  } catch (err) {
    console.error('Get subjects error:', err);
    res.status(500).json({ error: 'Failed to load subjects' });
  }
});

router.post('/subjects', requireRole('admin'), sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const { name, code } = req.body || {};
    const cleanName = parseRequiredText(name, 'Subject name', 80);
    const cleanCode = sanitizeText(code, 20).toUpperCase();
    const [created] = await db
      .insert(subjects)
      .values({
        organizationId: req.authUser!.organizationId,
        name: cleanName,
        code: cleanCode,
      })
      .returning();
    res.status(201).json({ subject: created });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Create subject error:', err);
    res.status(400).json({ error: 'Subject already exists or invalid' });
  }
});

export default router;
