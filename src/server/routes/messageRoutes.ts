import crypto from 'node:crypto';
import { Router } from 'express';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db, getSqliteClient } from '../../db/index.ts';
import { classes, divisions, studentPhotos } from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../auth.ts';
import { logActivity } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseBoundedInt,
  parseEnum,
  parseIsoDate,
  parseOptionalPositiveInt,
  parseOptionalRequestKey,
  parsePositiveInt,
  sanitizeMultilineText,
  sanitizeText,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);

const MAX_MESSAGE_LENGTH = 2000;
const BULK_BATCH_SIZE = 25;
const MAX_CHUNK_SIZE = 50;

function makePreview(content: string): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 160) return singleLine;
  return `${singleLine.slice(0, 157)}...`;
}

function parseMessageContent(raw: unknown): string {
  const cleaned = sanitizeMultilineText(raw, MAX_MESSAGE_LENGTH).trim();
  if (!cleaned) {
    throw new ValidationError('Message content cannot be empty');
  }
  return cleaned;
}

function toIsoFromEpochSec(val: number | Date | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  const ms = num > 1_000_000_000_000 ? num : num * 1000;
  return new Date(ms).toISOString();
}

function parseOptionalDateBound(
  raw: unknown,
  endOfDay: boolean
): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const iso = parseIsoDate(raw);
  const [y, m, d] = iso.split('-').map(Number);
  const dt = endOfDay
    ? Date.UTC(y, m - 1, d, 23, 59, 59, 999)
    : Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  return Math.floor(dt / 1000);
}

function resolveBulkTargets(
  organizationId: number,
  scopeType: 'class' | 'all_students',
  classId: number | null,
  divisionId: number | null
): {
  targetLabel: string;
  students: Array<{
    id: number;
    userId: number | null;
    fullName: string;
    rollNumber: string;
    className: string;
    divisionName: string;
  }>;
} {
  const sqlite = getSqliteClient();

  if (scopeType === 'class') {
    if (!classId) {
      throw new ValidationError('Please select a class for class-wise messaging');
    }
    const cls = sqlite
      .prepare('SELECT id, name FROM classes WHERE id = ? AND organization_id = ? LIMIT 1')
      .get(classId, organizationId) as { id: number; name: string } | undefined;
    if (!cls) {
      throw new ValidationError('Selected class was not found', 404);
    }

    let divName = '';
    if (divisionId) {
      const div = sqlite
        .prepare(
          'SELECT id, name FROM divisions WHERE id = ? AND class_id = ? AND organization_id = ? LIMIT 1'
        )
        .get(divisionId, classId, organizationId) as { id: number; name: string } | undefined;
      if (!div) {
        throw new ValidationError('Selected section was not found in this class', 404);
      }
      divName = div.name;
    }

    const rows = (
      divisionId
        ? sqlite
            .prepare(
              `SELECT s.id, s.user_id AS userId, s.full_name AS fullName, s.roll_number AS rollNumber,
                      c.name AS className, d.name AS divisionName
               FROM students s
               INNER JOIN classes c ON c.id = s.class_id
               INNER JOIN divisions d ON d.id = s.division_id
               WHERE s.organization_id = ? AND s.is_active = 1 AND s.class_id = ? AND s.division_id = ?
               ORDER BY s.roll_number ASC, s.full_name ASC`
            )
            .all(organizationId, classId, divisionId)
        : sqlite
            .prepare(
              `SELECT s.id, s.user_id AS userId, s.full_name AS fullName, s.roll_number AS rollNumber,
                      c.name AS className, d.name AS divisionName
               FROM students s
               INNER JOIN classes c ON c.id = s.class_id
               INNER JOIN divisions d ON d.id = s.division_id
               WHERE s.organization_id = ? AND s.is_active = 1 AND s.class_id = ?
               ORDER BY d.name ASC, s.roll_number ASC, s.full_name ASC`
            )
            .all(organizationId, classId)
    ) as Array<{
      id: number;
      userId: number | null;
      fullName: string;
      rollNumber: string;
      className: string;
      divisionName: string;
    }>;

    return {
      targetLabel: divName ? `${cls.name} — Section ${divName}` : `${cls.name} (All Sections)`,
      students: rows,
    };
  }

  const rows = sqlite
    .prepare(
      `SELECT s.id, s.user_id AS userId, s.full_name AS fullName, s.roll_number AS rollNumber,
              c.name AS className, d.name AS divisionName
       FROM students s
       INNER JOIN classes c ON c.id = s.class_id
       INNER JOIN divisions d ON d.id = s.division_id
       WHERE s.organization_id = ? AND s.is_active = 1
       ORDER BY c.name ASC, d.name ASC, s.roll_number ASC, s.full_name ASC`
    )
    .all(organizationId) as Array<{
    id: number;
    userId: number | null;
    fullName: string;
    rollNumber: string;
    className: string;
    divisionName: string;
  }>;

  return {
    targetLabel: 'All Active Students',
    students: rows,
  };
}

// 1. Unread count badge for sidebar & dashboards
router.get('/unread-count', async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const sqlite = getSqliteClient();

    if (user.role === 'student') {
      if (!user.studentId) {
        return res.json({ unreadCount: 0, ownUnread: 0, totalMonitoredUnread: 0 });
      }
      const row = sqlite
        .prepare(
          'SELECT COALESCE(SUM(unread_for_student), 0) AS cnt FROM message_conversations WHERE organization_id = ? AND student_id = ?'
        )
        .get(user.organizationId, user.studentId) as { cnt: number };
      const cnt = Number(row?.cnt || 0);
      return res.json({ unreadCount: cnt, ownUnread: cnt, totalMonitoredUnread: 0 });
    }

    const ownRow = sqlite
      .prepare(
        'SELECT COALESCE(SUM(unread_for_staff), 0) AS cnt FROM message_conversations WHERE organization_id = ? AND staff_user_id = ?'
      )
      .get(user.organizationId, user.id) as { cnt: number };
    const ownUnread = Number(ownRow?.cnt || 0);

    if (user.role === 'admin') {
      const allRow = sqlite
        .prepare(
          'SELECT COALESCE(SUM(unread_for_staff), 0) AS cnt, COUNT(*) AS convCount FROM message_conversations WHERE organization_id = ?'
        )
        .get(user.organizationId) as { cnt: number; convCount: number };
      return res.json({
        unreadCount: ownUnread,
        ownUnread,
        totalMonitoredUnread: Number(allRow?.cnt || 0),
        totalConversations: Number(allRow?.convCount || 0),
      });
    }

    return res.json({ unreadCount: ownUnread, ownUnread, totalMonitoredUnread: 0 });
  } catch (err) {
    console.error('Unread count error:', err);
    return res.status(500).json({ error: 'Failed to load unread message count' });
  }
});

// 2. Searchable recipients & class/division/staff picker lists (Admin & Teacher only)
router.get('/recipients', requireRole('admin', 'teacher'), async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const search = sanitizeText(req.query.search, 120).toLowerCase();
    const classId = parseOptionalPositiveInt(req.query.classId, 'classId');
    const divisionId = parseOptionalPositiveInt(req.query.divisionId, 'divisionId');
    const limit = parseBoundedInt(req.query.limit, 1, 500, 150, 'limit');

    const classRows = await db
      .select({ id: classes.id, name: classes.name })
      .from(classes)
      .where(eq(classes.organizationId, user.organizationId))
      .orderBy(asc(classes.name));

    const divisionRows = await db
      .select({ id: divisions.id, classId: divisions.classId, name: divisions.name })
      .from(divisions)
      .where(eq(divisions.organizationId, user.organizationId))
      .orderBy(asc(divisions.name));

    const divByClass = new Map<number, Array<{ id: number; name: string }>>();
    for (const d of divisionRows) {
      const list = divByClass.get(d.classId) || [];
      list.push({ id: d.id, name: d.name });
      divByClass.set(d.classId, list);
    }

    const sqlite = getSqliteClient();
    const whereClauses = ['s.organization_id = ?', 's.is_active = 1'];
    const params: unknown[] = [user.organizationId];

    if (classId) {
      whereClauses.push('s.class_id = ?');
      params.push(classId);
    }
    if (divisionId) {
      whereClauses.push('s.division_id = ?');
      params.push(divisionId);
    }
    if (search) {
      const like = `%${search}%`;
      whereClauses.push(
        '(LOWER(s.full_name) LIKE ? OR LOWER(s.student_code) LIKE ? OR LOWER(COALESCE(s.admission_number, \'\')) LIKE ? OR LOWER(s.roll_number) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(d.name) LIKE ?)'
      );
      params.push(like, like, like, like, like, like);
    }

    const studentRows = sqlite
      .prepare(
        `SELECT s.id, s.student_code AS studentCode, COALESCE(s.admission_number, '') AS admissionNumber,
                s.full_name AS fullName, s.roll_number AS rollNumber,
                s.class_id AS classId, c.name AS className,
                s.division_id AS divisionId, d.name AS divisionName
         FROM students s
         INNER JOIN classes c ON c.id = s.class_id
         INNER JOIN divisions d ON d.id = s.division_id
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY c.name ASC, d.name ASC, s.roll_number ASC, s.full_name ASC
         LIMIT ?`
      )
      .all(...params, limit) as Array<{
      id: number;
      studentCode: string;
      admissionNumber: string;
      fullName: string;
      rollNumber: string;
      classId: number;
      className: string;
      divisionId: number;
      divisionName: string;
    }>;

    const studentIds = studentRows.map((s) => s.id);
    const photoMap = new Map<number, string>();
    if (studentIds.length > 0) {
      const photos = await db
        .select({ studentId: studentPhotos.studentId, imageData: studentPhotos.imageData })
        .from(studentPhotos)
        .where(
          and(
            eq(studentPhotos.organizationId, user.organizationId),
            inArray(studentPhotos.studentId, studentIds)
          )
        );
      for (const p of photos) {
        if (p.imageData) photoMap.set(p.studentId, p.imageData);
      }
    }

    const totalActiveRow = sqlite
      .prepare('SELECT COUNT(*) AS cnt FROM students WHERE organization_id = ? AND is_active = 1')
      .get(user.organizationId) as { cnt: number };

    let staff: Array<{ userId: number; fullName: string; role: 'admin' | 'teacher'; email: string }> = [];
    if (user.role === 'admin') {
      staff = sqlite
        .prepare(
          `SELECT u.id AS userId, u.full_name AS fullName, u.role AS role, u.email AS email
           FROM user_profiles u
           INNER JOIN organization_members m ON m.user_id = u.id
           WHERE m.organization_id = ? AND u.role IN ('admin', 'teacher')
           ORDER BY u.role ASC, u.full_name ASC`
        )
        .all(user.organizationId) as Array<{
        userId: number;
        fullName: string;
        role: 'admin' | 'teacher';
        email: string;
      }>;
    }

    return res.json({
      students: studentRows.map((s) => ({
        ...s,
        hasPhoto: photoMap.has(s.id),
        photoPreview: photoMap.get(s.id) || null,
      })),
      totalActiveStudents: Number(totalActiveRow?.cnt || 0),
      classes: classRows.map((c) => ({
        id: c.id,
        name: c.name,
        divisions: divByClass.get(c.id) || [],
      })),
      staff,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Recipients fetch error:', err);
    return res.status(500).json({ error: 'Failed to load message recipients' });
  }
});

// 3. List conversations (strict RBAC: student own only, teacher own only, admin mine or all)
router.get('/conversations', async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const requestedScope = sanitizeText(req.query.scope, 16) || 'mine';
    const scope = parseEnum(requestedScope, ['mine', 'all'] as const, 'scope');
    const search = sanitizeText(req.query.search, 120).toLowerCase();
    const teacherUserId = parseOptionalPositiveInt(req.query.teacherUserId, 'teacherUserId');
    const studentId = parseOptionalPositiveInt(req.query.studentId, 'studentId');
    const classId = parseOptionalPositiveInt(req.query.classId, 'classId');
    const dateFromSec = parseOptionalDateBound(req.query.dateFrom, false);
    const dateToSec = parseOptionalDateBound(req.query.dateTo, true);

    if (scope === 'all' && user.role !== 'admin') {
      void recordSecurityEvent({
        organizationId: user.organizationId,
        userId: user.id,
        email: user.email,
        eventType: 'rbac_denied',
        severity: 'warning',
        req,
        details: { reason: 'Non-admin attempted to list all monitored conversations' },
      });
      return res.status(403).json({
        error: 'Only administrators can view all institute conversations.',
      });
    }

    if (user.role === 'student' && !user.studentId) {
      return res.json({ conversations: [] });
    }

    const sqlite = getSqliteClient();
    const where: string[] = ['mc.organization_id = ?'];
    const params: unknown[] = [user.organizationId];

    if (user.role === 'student') {
      where.push('mc.student_id = ?');
      params.push(user.studentId);
    } else if (user.role === 'teacher' || scope === 'mine') {
      where.push('mc.staff_user_id = ?');
      params.push(user.id);
    }

    if (user.role === 'admin' && scope === 'all') {
      if (teacherUserId) {
        where.push('mc.staff_user_id = ?');
        params.push(teacherUserId);
      }
      if (studentId) {
        where.push('mc.student_id = ?');
        params.push(studentId);
      }
    }

    if (classId && user.role !== 'student') {
      where.push('s.class_id = ?');
      params.push(classId);
    }

    if (dateFromSec !== null || dateToSec !== null) {
      const subConds = ['im.conversation_id = mc.id'];
      if (dateFromSec !== null) {
        subConds.push('im.created_at >= ?');
        params.push(dateFromSec);
      }
      if (dateToSec !== null) {
        subConds.push('im.created_at <= ?');
        params.push(dateToSec);
      }
      where.push(`EXISTS (SELECT 1 FROM internal_messages im WHERE ${subConds.join(' AND ')})`);
    }

    if (search) {
      const like = `%${search}%`;
      if (user.role === 'student') {
        where.push(
          `(LOWER(u.full_name) LIKE ? OR LOWER(mc.last_message_preview) LIKE ? OR EXISTS (SELECT 1 FROM internal_messages im WHERE im.conversation_id = mc.id AND LOWER(im.content) LIKE ?))`
        );
        params.push(like, like, like);
      } else {
        where.push(
          `(LOWER(s.full_name) LIKE ? OR LOWER(s.student_code) LIKE ? OR LOWER(s.roll_number) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(u.full_name) LIKE ? OR EXISTS (SELECT 1 FROM internal_messages im WHERE im.conversation_id = mc.id AND LOWER(im.content) LIKE ?))`
        );
        params.push(like, like, like, like, like, like);
      }
    }

    const rows = sqlite
      .prepare(
        `SELECT mc.id,
                mc.staff_user_id AS staffUserId,
                u.full_name AS staffName,
                mc.staff_role AS staffRole,
                mc.student_id AS studentId,
                s.full_name AS studentName,
                s.student_code AS studentCode,
                s.roll_number AS rollNumber,
                s.class_id AS classId,
                c.name AS className,
                s.division_id AS divisionId,
                d.name AS divisionName,
                mc.last_message_preview AS lastMessagePreview,
                mc.last_message_at AS lastMessageAt,
                mc.last_sender_role AS lastSenderRole,
                mc.unread_for_staff AS unreadForStaff,
                mc.unread_for_student AS unreadForStudent,
                (SELECT COUNT(*) FROM internal_messages im WHERE im.conversation_id = mc.id) AS messageCount
         FROM message_conversations mc
         INNER JOIN user_profiles u ON u.id = mc.staff_user_id
         INNER JOIN students s ON s.id = mc.student_id
         INNER JOIN classes c ON c.id = s.class_id
         INNER JOIN divisions d ON d.id = s.division_id
         WHERE ${where.join(' AND ')}
         ORDER BY mc.last_message_at DESC, mc.id DESC
         LIMIT 300`
      )
      .all(...params) as Array<{
      id: number;
      staffUserId: number;
      staffName: string;
      staffRole: 'admin' | 'teacher';
      studentId: number;
      studentName: string;
      studentCode: string;
      rollNumber: string;
      classId: number;
      className: string;
      divisionId: number;
      divisionName: string;
      lastMessagePreview: string;
      lastMessageAt: number;
      lastSenderRole: 'admin' | 'teacher' | 'student' | '';
      unreadForStaff: number;
      unreadForStudent: number;
      messageCount: number;
    }>;

    const studentIds = Array.from(new Set(rows.map((r) => r.studentId)));
    const photoMap = new Map<number, string>();
    if (studentIds.length > 0 && user.role !== 'student') {
      const photos = await db
        .select({ studentId: studentPhotos.studentId, imageData: studentPhotos.imageData })
        .from(studentPhotos)
        .where(
          and(
            eq(studentPhotos.organizationId, user.organizationId),
            inArray(studentPhotos.studentId, studentIds)
          )
        );
      for (const p of photos) {
        if (p.imageData) photoMap.set(p.studentId, p.imageData);
      }
    }

    const conversations = rows.map((r) => {
      const isOwnConversation =
        user.role === 'student'
          ? r.studentId === user.studentId
          : r.staffUserId === user.id;
      const unreadCount =
        user.role === 'student'
          ? Number(r.unreadForStudent || 0)
          : isOwnConversation
            ? Number(r.unreadForStaff || 0)
            : 0;
      return {
        ...r,
        studentPhotoPreview: photoMap.get(r.studentId) || null,
        lastMessageAt: toIsoFromEpochSec(r.lastMessageAt) || new Date().toISOString(),
        unreadCount,
        unreadForStaff: Number(r.unreadForStaff || 0),
        unreadForStudent: Number(r.unreadForStudent || 0),
        isOwnConversation,
        messageCount: Number(r.messageCount || 0),
      };
    });

    return res.json({ conversations });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('List conversations error:', err);
    return res.status(500).json({ error: 'Failed to load conversations' });
  }
});

// 4. Fetch messages in a conversation (strict ownership / admin monitoring read-only)
router.get('/conversations/:id/messages', async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const conversationId = parsePositiveInt(req.params.id, 'conversation ID');
    const shouldMarkRead = req.query.markRead !== '0';
    const search = sanitizeText(req.query.search, 120).toLowerCase();
    const dateFromSec = parseOptionalDateBound(req.query.dateFrom, false);
    const dateToSec = parseOptionalDateBound(req.query.dateTo, true);

    const sqlite = getSqliteClient();
    const conv = sqlite
      .prepare(
        `SELECT mc.*, u.full_name AS staffName,
                s.full_name AS studentName, s.student_code AS studentCode,
                s.roll_number AS rollNumber, s.class_id AS classId, c.name AS className,
                s.division_id AS divisionId, d.name AS divisionName
         FROM message_conversations mc
         INNER JOIN user_profiles u ON u.id = mc.staff_user_id
         INNER JOIN students s ON s.id = mc.student_id
         INNER JOIN classes c ON c.id = s.class_id
         INNER JOIN divisions d ON d.id = s.division_id
         WHERE mc.id = ? AND mc.organization_id = ?
         LIMIT 1`
      )
      .get(conversationId, user.organizationId) as Record<string, unknown> | undefined;

    if (!conv) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const staffUserId = Number(conv.staff_user_id);
    const studentId = Number(conv.student_id);
    const isOwnStaff = (user.role === 'admin' || user.role === 'teacher') && staffUserId === user.id;
    const isOwnStudent = user.role === 'student' && user.studentId === studentId;
    const isAdminMonitoring = user.role === 'admin' && !isOwnStaff;

    if (!isOwnStaff && !isOwnStudent && !isAdminMonitoring) {
      void recordSecurityEvent({
        organizationId: user.organizationId,
        userId: user.id,
        email: user.email,
        eventType: 'rbac_denied',
        severity: 'warning',
        req,
        details: { reason: 'Unauthorized conversation read attempt', conversationId },
      });
      return res.status(403).json({ error: 'You do not have permission to view this conversation.' });
    }

    // Mark incoming messages as read ONLY for the owning participant (never for admin monitoring a teacher thread).
    if (shouldMarkRead && (isOwnStaff || isOwnStudent)) {
      const nowSec = Math.floor(Date.now() / 1000);
      const markTx = sqlite.transaction(() => {
        if (isOwnStudent) {
          sqlite
            .prepare(
              `UPDATE internal_messages
               SET read_at = ?, delivery_status = 'read'
               WHERE conversation_id = ? AND sender_role != 'student' AND read_at IS NULL`
            )
            .run(nowSec, conversationId);
          if (Number(conv.unread_for_student || 0) > 0) {
            sqlite
              .prepare(
                'UPDATE message_conversations SET unread_for_student = 0, updated_at = ? WHERE id = ?'
              )
              .run(nowSec, conversationId);
            conv.unread_for_student = 0;
          }
        } else if (isOwnStaff) {
          sqlite
            .prepare(
              `UPDATE internal_messages
               SET read_at = ?, delivery_status = 'read'
               WHERE conversation_id = ? AND sender_role = 'student' AND read_at IS NULL`
            )
            .run(nowSec, conversationId);
          if (Number(conv.unread_for_staff || 0) > 0) {
            sqlite
              .prepare(
                'UPDATE message_conversations SET unread_for_staff = 0, updated_at = ? WHERE id = ?'
              )
              .run(nowSec, conversationId);
            conv.unread_for_staff = 0;
          }
        }
      });
      markTx();
    }

    const msgWhere = ['im.conversation_id = ?', 'im.organization_id = ?'];
    const msgParams: unknown[] = [conversationId, user.organizationId];
    if (dateFromSec !== null) {
      msgWhere.push('im.created_at >= ?');
      msgParams.push(dateFromSec);
    }
    if (dateToSec !== null) {
      msgWhere.push('im.created_at <= ?');
      msgParams.push(dateToSec);
    }
    if (search) {
      msgWhere.push('LOWER(im.content) LIKE ?');
      msgParams.push(`%${search}%`);
    }

    const msgRows = sqlite
      .prepare(
        `SELECT im.id,
                im.message_uid AS messageUid,
                im.conversation_id AS conversationId,
                im.sender_user_id AS senderUserId,
                u.full_name AS senderName,
                im.sender_role AS senderRole,
                im.recipient_student_id AS recipientStudentId,
                im.content,
                im.delivery_status AS deliveryStatus,
                im.bulk_group_id AS bulkGroupId,
                bmg.target_label AS bulkTargetLabel,
                im.read_at AS readAt,
                im.created_at AS createdAt
         FROM internal_messages im
         INNER JOIN user_profiles u ON u.id = im.sender_user_id
         LEFT JOIN bulk_message_groups bmg ON bmg.id = im.bulk_group_id
         WHERE ${msgWhere.join(' AND ')}
         ORDER BY im.created_at ASC, im.id ASC
         LIMIT 1000`
      )
      .all(...msgParams) as Array<{
      id: number;
      messageUid: string;
      conversationId: number;
      senderUserId: number;
      senderName: string;
      senderRole: 'admin' | 'teacher' | 'student';
      recipientStudentId: number;
      content: string;
      deliveryStatus: 'sent' | 'delivered' | 'read' | 'failed';
      bulkGroupId: number | null;
      bulkTargetLabel: string | null;
      readAt: number | null;
      createdAt: number;
    }>;

    let studentPhotoPreview: string | null = null;
    if (user.role !== 'student') {
      const [photo] = await db
        .select({ imageData: studentPhotos.imageData })
        .from(studentPhotos)
        .where(
          and(
            eq(studentPhotos.organizationId, user.organizationId),
            eq(studentPhotos.studentId, studentId)
          )
        )
        .limit(1);
      studentPhotoPreview = photo?.imageData || null;
    }

    return res.json({
      conversation: {
        id: Number(conv.id),
        staffUserId,
        staffName: String(conv.staffName || ''),
        staffRole: String(conv.staff_role) as 'admin' | 'teacher',
        studentId,
        studentName: String(conv.studentName || ''),
        studentCode: String(conv.studentCode || ''),
        rollNumber: String(conv.rollNumber || ''),
        classId: Number(conv.classId),
        className: String(conv.className || ''),
        divisionId: Number(conv.divisionId),
        divisionName: String(conv.divisionName || ''),
        studentPhotoPreview,
        lastMessagePreview: String(conv.last_message_preview || ''),
        lastMessageAt: toIsoFromEpochSec(Number(conv.last_message_at)) || new Date().toISOString(),
        lastSenderRole: String(conv.last_sender_role || ''),
        unreadCount: isOwnStudent
          ? Number(conv.unread_for_student || 0)
          : isOwnStaff
            ? Number(conv.unread_for_staff || 0)
            : 0,
        unreadForStaff: Number(conv.unread_for_staff || 0),
        unreadForStudent: Number(conv.unread_for_student || 0),
        isOwnConversation: isOwnStaff || isOwnStudent,
      },
      messages: msgRows.map((m) => ({
        id: m.id,
        messageUid: m.messageUid,
        conversationId: m.conversationId,
        senderUserId: m.senderUserId,
        senderName: m.senderName,
        senderRole: m.senderRole,
        recipientStudentId: m.recipientStudentId,
        content: m.content,
        deliveryStatus: m.deliveryStatus,
        // Never expose bulk group details or other recipient counts/labels to students.
        bulkGroupId: user.role === 'student' ? null : m.bulkGroupId,
        bulkTargetLabel: user.role === 'student' ? null : m.bulkTargetLabel,
        readAt: toIsoFromEpochSec(m.readAt),
        createdAt: toIsoFromEpochSec(m.createdAt) || new Date().toISOString(),
        isMine: m.senderUserId === user.id,
      })),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Fetch conversation messages error:', err);
    return res.status(500).json({ error: 'Failed to load messages' });
  }
});

// 5. Explicitly mark a conversation read (owning participant only)
router.post('/conversations/:id/read', async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const conversationId = parsePositiveInt(req.params.id, 'conversation ID');
    const sqlite = getSqliteClient();
    const conv = sqlite
      .prepare(
        'SELECT id, staff_user_id, student_id FROM message_conversations WHERE id = ? AND organization_id = ? LIMIT 1'
      )
      .get(conversationId, user.organizationId) as
      | { id: number; staff_user_id: number; student_id: number }
      | undefined;

    if (!conv) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const isOwnStaff =
      (user.role === 'admin' || user.role === 'teacher') && conv.staff_user_id === user.id;
    const isOwnStudent = user.role === 'student' && user.studentId === conv.student_id;
    if (!isOwnStaff && !isOwnStudent) {
      return res.status(403).json({ error: 'Only conversation participants can mark messages as read.' });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const tx = sqlite.transaction(() => {
      if (isOwnStudent) {
        sqlite
          .prepare(
            `UPDATE internal_messages
             SET read_at = ?, delivery_status = 'read'
             WHERE conversation_id = ? AND sender_role != 'student' AND read_at IS NULL`
          )
          .run(nowSec, conversationId);
        sqlite
          .prepare(
            'UPDATE message_conversations SET unread_for_student = 0, updated_at = ? WHERE id = ?'
          )
          .run(nowSec, conversationId);
      } else {
        sqlite
          .prepare(
            `UPDATE internal_messages
             SET read_at = ?, delivery_status = 'read'
             WHERE conversation_id = ? AND sender_role = 'student' AND read_at IS NULL`
          )
          .run(nowSec, conversationId);
        sqlite
          .prepare(
            'UPDATE message_conversations SET unread_for_staff = 0, updated_at = ? WHERE id = ?'
          )
          .run(nowSec, conversationId);
      }
    });
    tx();

    return res.json({ success: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Mark read error:', err);
    return res.status(500).json({ error: 'Failed to mark conversation as read' });
  }
});

// 6. Send individual private message to a student (Admin & Teacher only)
router.post(
  '/send',
  requireRole('admin', 'teacher'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const studentId = parsePositiveInt(body.studentId, 'student ID');
      const content = parseMessageContent(body.content);
      const clientRequestId = parseOptionalRequestKey(body.clientRequestId, 'clientRequestId');

      const sqlite = getSqliteClient();
      const student = sqlite
        .prepare(
          'SELECT id, user_id, full_name, is_active FROM students WHERE id = ? AND organization_id = ? LIMIT 1'
        )
        .get(studentId, user.organizationId) as
        | { id: number; user_id: number | null; full_name: string; is_active: number }
        | undefined;

      if (!student) {
        return res.status(404).json({ error: 'Student not found' });
      }
      if (!student.is_active) {
        return res.status(400).json({ error: 'Cannot send a message to an inactive student' });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const preview = makePreview(content);
      const messageUid = `msg_${crypto.randomBytes(12).toString('hex')}`;

      const result = sqlite.transaction(() => {
        if (clientRequestId) {
          const existingMsg = sqlite
            .prepare(
              `SELECT id, message_uid, conversation_id, content, delivery_status, read_at, created_at
               FROM internal_messages
               WHERE organization_id = ? AND sender_user_id = ? AND client_request_id = ?
               LIMIT 1`
            )
            .get(user.organizationId, user.id, clientRequestId) as
            | {
                id: number;
                message_uid: string;
                conversation_id: number;
                content: string;
                delivery_status: string;
                read_at: number | null;
                created_at: number;
              }
            | undefined;
          if (existingMsg) {
            return { duplicate: true, message: existingMsg, conversationId: existingMsg.conversation_id };
          }
        }

        let conv = sqlite
          .prepare(
            `SELECT id FROM message_conversations
             WHERE organization_id = ? AND staff_user_id = ? AND student_id = ?
             LIMIT 1`
          )
          .get(user.organizationId, user.id, student.id) as { id: number } | undefined;

        let conversationId: number;
        if (conv) {
          conversationId = conv.id;
          sqlite
            .prepare(
              `UPDATE message_conversations
               SET last_message_preview = ?, last_message_at = ?, last_sender_role = ?,
                   unread_for_student = unread_for_student + 1, updated_at = ?
               WHERE id = ?`
            )
            .run(preview, nowSec, user.role, nowSec, conversationId);
        } else {
          const ins = sqlite
            .prepare(
              `INSERT INTO message_conversations (
                 organization_id, staff_user_id, staff_role, student_id,
                 last_message_preview, last_message_at, last_sender_role,
                 unread_for_staff, unread_for_student, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`
            )
            .run(
              user.organizationId,
              user.id,
              user.role,
              student.id,
              preview,
              nowSec,
              user.role,
              nowSec,
              nowSec
            );
          conversationId = Number(ins.lastInsertRowid);
        }

        const msgIns = sqlite
          .prepare(
            `INSERT INTO internal_messages (
               message_uid, organization_id, conversation_id, sender_user_id,
               sender_role, recipient_student_id, content, delivery_status,
               bulk_group_id, client_request_id, read_at, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered', NULL, ?, NULL, ?)`
          )
          .run(
            messageUid,
            user.organizationId,
            conversationId,
            user.id,
            user.role,
            student.id,
            content,
            clientRequestId,
            nowSec
          );

        if (student.user_id) {
          const roleLabel = user.role === 'admin' ? 'Admin' : 'Teacher';
          sqlite
            .prepare(
              `INSERT INTO notifications (organization_id, user_id, type, title, message, is_read, metadata, created_at)
               VALUES (?, ?, 'message', ?, ?, 0, ?, ?)`
            )
            .run(
              user.organizationId,
              student.user_id,
              `New message from ${user.fullName} (${roleLabel})`,
              preview,
              JSON.stringify({ conversationId }),
              nowSec
            );
        }

        return {
          duplicate: false,
          conversationId,
          message: {
            id: Number(msgIns.lastInsertRowid),
            message_uid: messageUid,
            conversation_id: conversationId,
            content,
            delivery_status: 'delivered',
            read_at: null,
            created_at: nowSec,
          },
        };
      })();

      return res.status(result.duplicate ? 200 : 201).json({
        duplicate: result.duplicate,
        conversationId: result.conversationId,
        message: {
          id: result.message.id,
          messageUid: result.message.message_uid,
          conversationId: result.message.conversation_id,
          senderUserId: user.id,
          senderName: user.fullName,
          senderRole: user.role,
          recipientStudentId: student.id,
          content: result.message.content,
          deliveryStatus: result.message.delivery_status,
          bulkGroupId: null,
          readAt: toIsoFromEpochSec(result.message.read_at),
          createdAt: toIsoFromEpochSec(result.message.created_at) || new Date().toISOString(),
          isMine: true,
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Send individual message error:', err);
      return res.status(500).json({ error: 'Failed to send message' });
    }
  }
);

// 7. Reply inside an existing private conversation (owning participant only)
router.post(
  '/conversations/:id/reply',
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const conversationId = parsePositiveInt(req.params.id, 'conversation ID');
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const content = parseMessageContent(body.content);
      const clientRequestId = parseOptionalRequestKey(body.clientRequestId, 'clientRequestId');

      const sqlite = getSqliteClient();
      const conv = sqlite
        .prepare(
          `SELECT mc.id, mc.staff_user_id, mc.staff_role, mc.student_id,
                  s.user_id AS student_user_id, s.full_name AS student_name, s.is_active AS student_active
           FROM message_conversations mc
           INNER JOIN students s ON s.id = mc.student_id
           WHERE mc.id = ? AND mc.organization_id = ?
           LIMIT 1`
        )
        .get(conversationId, user.organizationId) as
        | {
            id: number;
            staff_user_id: number;
            staff_role: 'admin' | 'teacher';
            student_id: number;
            student_user_id: number | null;
            student_name: string;
            student_active: number;
          }
        | undefined;

      if (!conv) {
        return res.status(404).json({ error: 'Conversation not found' });
      }

      const isOwnStaff =
        (user.role === 'admin' || user.role === 'teacher') && conv.staff_user_id === user.id;
      const isOwnStudent = user.role === 'student' && user.studentId === conv.student_id;

      if (!isOwnStaff && !isOwnStudent) {
        if (user.role === 'admin') {
          return res.status(403).json({
            error:
              'Monitoring view is read-only for other teachers’ conversations. Use "Message Student Directly" to open your own conversation with this student.',
          });
        }
        void recordSecurityEvent({
          organizationId: user.organizationId,
          userId: user.id,
          email: user.email,
          eventType: 'rbac_denied',
          severity: 'warning',
          req,
          details: { reason: 'Unauthorized conversation reply attempt', conversationId },
        });
        return res.status(403).json({ error: 'You cannot reply to this conversation.' });
      }

      if (isOwnStaff && !conv.student_active) {
        return res.status(400).json({ error: 'Cannot message an inactive student' });
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const preview = makePreview(content);
      const messageUid = `msg_${crypto.randomBytes(12).toString('hex')}`;

      const result = sqlite.transaction(() => {
        if (clientRequestId) {
          const existingMsg = sqlite
            .prepare(
              `SELECT id, message_uid, conversation_id, content, delivery_status, read_at, created_at
               FROM internal_messages
               WHERE organization_id = ? AND sender_user_id = ? AND client_request_id = ?
               LIMIT 1`
            )
            .get(user.organizationId, user.id, clientRequestId) as
            | {
                id: number;
                message_uid: string;
                conversation_id: number;
                content: string;
                delivery_status: string;
                read_at: number | null;
                created_at: number;
              }
            | undefined;
          if (existingMsg) {
            return { duplicate: true, message: existingMsg };
          }
        }

        const ins = sqlite
          .prepare(
            `INSERT INTO internal_messages (
               message_uid, organization_id, conversation_id, sender_user_id,
               sender_role, recipient_student_id, content, delivery_status,
               bulk_group_id, client_request_id, read_at, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered', NULL, ?, NULL, ?)`
          )
          .run(
            messageUid,
            user.organizationId,
            conversationId,
            user.id,
            user.role,
            conv.student_id,
            content,
            clientRequestId,
            nowSec
          );

        if (isOwnStudent) {
          sqlite
            .prepare(
              `UPDATE message_conversations
               SET last_message_preview = ?, last_message_at = ?, last_sender_role = 'student',
                   unread_for_staff = unread_for_staff + 1, updated_at = ?
               WHERE id = ?`
            )
            .run(preview, nowSec, nowSec, conversationId);
          sqlite
            .prepare(
              `INSERT INTO notifications (organization_id, user_id, type, title, message, is_read, metadata, created_at)
               VALUES (?, ?, 'message', ?, ?, 0, ?, ?)`
            )
            .run(
              user.organizationId,
              conv.staff_user_id,
              `Reply from ${conv.student_name}`,
              preview,
              JSON.stringify({ conversationId }),
              nowSec
            );
        } else {
          sqlite
            .prepare(
              `UPDATE message_conversations
               SET last_message_preview = ?, last_message_at = ?, last_sender_role = ?,
                   unread_for_student = unread_for_student + 1, updated_at = ?
               WHERE id = ?`
            )
            .run(preview, nowSec, user.role, nowSec, conversationId);
          if (conv.student_user_id) {
            const roleLabel = user.role === 'admin' ? 'Admin' : 'Teacher';
            sqlite
              .prepare(
                `INSERT INTO notifications (organization_id, user_id, type, title, message, is_read, metadata, created_at)
                 VALUES (?, ?, 'message', ?, ?, 0, ?, ?)`
              )
              .run(
                user.organizationId,
                conv.student_user_id,
                `New message from ${user.fullName} (${roleLabel})`,
                preview,
                JSON.stringify({ conversationId }),
                nowSec
              );
          }
        }

        return {
          duplicate: false,
          message: {
            id: Number(ins.lastInsertRowid),
            message_uid: messageUid,
            conversation_id: conversationId,
            content,
            delivery_status: 'delivered',
            read_at: null,
            created_at: nowSec,
          },
        };
      })();

      return res.status(result.duplicate ? 200 : 201).json({
        duplicate: result.duplicate,
        message: {
          id: result.message.id,
          messageUid: result.message.message_uid,
          conversationId: result.message.conversation_id,
          senderUserId: user.id,
          senderName: user.fullName,
          senderRole: user.role,
          recipientStudentId: conv.student_id,
          content: result.message.content,
          deliveryStatus: result.message.delivery_status,
          bulkGroupId: null,
          readAt: toIsoFromEpochSec(result.message.read_at),
          createdAt: toIsoFromEpochSec(result.message.created_at) || new Date().toISOString(),
          isMine: true,
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Reply error:', err);
      return res.status(500).json({ error: 'Failed to send reply' });
    }
  }
);

// 8. Bulk preview — returns exact active recipient count before confirmation
router.post('/bulk/preview', requireRole('admin', 'teacher'), async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const scopeType = parseEnum(body.scopeType, ['class', 'all_students'] as const, 'scopeType');
    const classId = parseOptionalPositiveInt(body.classId, 'classId');
    const divisionId = parseOptionalPositiveInt(body.divisionId, 'divisionId');

    const resolved = resolveBulkTargets(user.organizationId, scopeType, classId, divisionId);
    return res.json({
      scopeType,
      targetLabel: resolved.targetLabel,
      totalRecipients: resolved.students.length,
      sampleStudents: resolved.students.slice(0, 5).map((s) => ({
        id: s.id,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        className: s.className,
        divisionName: s.divisionName,
      })),
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Bulk preview error:', err);
    return res.status(500).json({ error: 'Failed to preview recipients' });
  }
});

// 9. Bulk init — creates an idempotent bulk group and returns ordered recipient IDs for batched dispatch
router.post(
  '/bulk/init',
  requireRole('admin', 'teacher'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      const scopeType = parseEnum(body.scopeType, ['class', 'all_students'] as const, 'scopeType');
      const classId = parseOptionalPositiveInt(body.classId, 'classId');
      const divisionId = parseOptionalPositiveInt(body.divisionId, 'divisionId');
      const content = parseMessageContent(body.content);
      const idempotencyKey = parseOptionalRequestKey(body.idempotencyKey, 'idempotencyKey');
      if (!idempotencyKey) {
        throw new ValidationError('A valid idempotencyKey is required for bulk messaging');
      }

      const resolved = resolveBulkTargets(
        user.organizationId,
        scopeType,
        scopeType === 'class' ? classId : null,
        scopeType === 'class' ? divisionId : null
      );
      if (resolved.students.length === 0) {
        return res.status(400).json({
          error: 'No active students match the selected recipient group.',
        });
      }

      const sqlite = getSqliteClient();
      const existing = sqlite
        .prepare(
          `SELECT * FROM bulk_message_groups
           WHERE organization_id = ? AND sender_user_id = ? AND idempotency_key = ?
           LIMIT 1`
        )
        .get(user.organizationId, user.id, idempotencyKey) as Record<string, unknown> | undefined;

      if (existing) {
        const alreadySent = new Set<number>(
          (
            sqlite
              .prepare(
                'SELECT recipient_student_id AS id FROM internal_messages WHERE bulk_group_id = ?'
              )
              .all(Number(existing.id)) as Array<{ id: number }>
          ).map((r) => r.id)
        );
        const remainingIds = resolved.students
          .map((s) => s.id)
          .filter((id) => !alreadySent.has(id));
        return res.status(200).json({
          duplicate: true,
          batchSize: BULK_BATCH_SIZE,
          recipientIds: remainingIds,
          group: {
            id: Number(existing.id),
            groupUid: String(existing.group_uid),
            senderUserId: Number(existing.sender_user_id),
            senderName: user.fullName,
            senderRole: String(existing.sender_role),
            scopeType: String(existing.scope_type),
            classId: existing.class_id ? Number(existing.class_id) : null,
            divisionId: existing.division_id ? Number(existing.division_id) : null,
            targetLabel: String(existing.target_label),
            content: String(existing.content),
            totalRecipients: Number(existing.total_recipients),
            sentCount: Number(existing.sent_count),
            failedCount: Number(existing.failed_count),
            status: String(existing.status),
            createdAt: toIsoFromEpochSec(Number(existing.created_at)) || new Date().toISOString(),
            updatedAt: toIsoFromEpochSec(Number(existing.updated_at)) || new Date().toISOString(),
          },
        });
      }

      const groupUid = `blk_${crypto.randomBytes(10).toString('hex')}`;
      const nowSec = Math.floor(Date.now() / 1000);
      const ins = sqlite
        .prepare(
          `INSERT INTO bulk_message_groups (
             group_uid, organization_id, sender_user_id, sender_role,
             scope_type, class_id, division_id, target_label, content,
             total_recipients, sent_count, failed_count, status, idempotency_key,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'sending', ?, ?, ?)`
        )
        .run(
          groupUid,
          user.organizationId,
          user.id,
          user.role,
          scopeType,
          scopeType === 'class' ? classId : null,
          scopeType === 'class' ? divisionId : null,
          resolved.targetLabel,
          content,
          resolved.students.length,
          idempotencyKey,
          nowSec,
          nowSec
        );
      const groupId = Number(ins.lastInsertRowid);

      await logActivity({
        organizationId: user.organizationId,
        userId: user.id,
        userName: user.fullName,
        action: 'Started bulk internal message',
        entityType: 'bulk_message',
        entityId: groupId,
        referenceText: `${resolved.targetLabel} (${resolved.students.length} students)`,
        details: { scopeType, totalRecipients: resolved.students.length },
      });

      void recordSecurityEvent({
        organizationId: user.organizationId,
        userId: user.id,
        email: user.email,
        eventType: 'bulk_message_sent',
        severity: 'info',
        req,
        details: { groupId, scopeType, targetLabel: resolved.targetLabel, totalRecipients: resolved.students.length },
      });

      return res.status(201).json({
        duplicate: false,
        batchSize: BULK_BATCH_SIZE,
        recipientIds: resolved.students.map((s) => s.id),
        group: {
          id: groupId,
          groupUid,
          senderUserId: user.id,
          senderName: user.fullName,
          senderRole: user.role,
          scopeType,
          classId: scopeType === 'class' ? classId : null,
          divisionId: scopeType === 'class' ? divisionId : null,
          targetLabel: resolved.targetLabel,
          content,
          totalRecipients: resolved.students.length,
          sentCount: 0,
          failedCount: 0,
          status: 'sending',
          createdAt: toIsoFromEpochSec(nowSec) || new Date().toISOString(),
          updatedAt: toIsoFromEpochSec(nowSec) || new Date().toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Bulk init error:', err);
      return res.status(500).json({ error: 'Failed to initialize bulk message' });
    }
  }
);

// 10. Bulk chunk — delivers one validated batch into private 1-to-1 student conversations (duplicate-proof)
router.post(
  '/bulk/:groupId/chunk',
  requireRole('admin', 'teacher'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const groupId = parsePositiveInt(req.params.groupId, 'bulk group ID');
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;
      if (!Array.isArray(body.studentIds)) {
        throw new ValidationError('studentIds must be an array');
      }
      if (body.studentIds.length > MAX_CHUNK_SIZE) {
        throw new ValidationError(`A single batch cannot exceed ${MAX_CHUNK_SIZE} recipients`);
      }

      const uniqueIds = Array.from(
        new Set(body.studentIds.map((raw) => parsePositiveInt(raw, 'student ID')))
      );

      const sqlite = getSqliteClient();
      const group = sqlite
        .prepare(
          'SELECT * FROM bulk_message_groups WHERE id = ? AND organization_id = ? LIMIT 1'
        )
        .get(groupId, user.organizationId) as Record<string, unknown> | undefined;

      if (!group) {
        return res.status(404).json({ error: 'Bulk message batch not found' });
      }
      if (Number(group.sender_user_id) !== user.id) {
        return res.status(403).json({ error: 'You cannot dispatch another user’s bulk message.' });
      }

      const scopeType = String(group.scope_type) as 'class' | 'all_students';
      const groupClassId = group.class_id ? Number(group.class_id) : null;
      const groupDivisionId = group.division_id ? Number(group.division_id) : null;
      const content = String(group.content);
      const preview = makePreview(content);
      const nowSec = Math.floor(Date.now() / 1000);
      const roleLabel = user.role === 'admin' ? 'Admin' : 'Teacher';

      const findStudentStmt = sqlite.prepare(
        `SELECT id, user_id, class_id, division_id, is_active
         FROM students
         WHERE id = ? AND organization_id = ?
         LIMIT 1`
      );
      const checkDupStmt = sqlite.prepare(
        `SELECT id FROM internal_messages
         WHERE bulk_group_id = ? AND recipient_student_id = ?
         LIMIT 1`
      );
      const findConvStmt = sqlite.prepare(
        `SELECT id FROM message_conversations
         WHERE organization_id = ? AND staff_user_id = ? AND student_id = ?
         LIMIT 1`
      );
      const insertConvStmt = sqlite.prepare(
        `INSERT INTO message_conversations (
           organization_id, staff_user_id, staff_role, student_id,
           last_message_preview, last_message_at, last_sender_role,
           unread_for_staff, unread_for_student, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`
      );
      const updateConvStmt = sqlite.prepare(
        `UPDATE message_conversations
         SET last_message_preview = ?, last_message_at = ?, last_sender_role = ?,
             unread_for_student = unread_for_student + 1, updated_at = ?
         WHERE id = ?`
      );
      const insertMsgStmt = sqlite.prepare(
        `INSERT INTO internal_messages (
           message_uid, organization_id, conversation_id, sender_user_id,
           sender_role, recipient_student_id, content, delivery_status,
           bulk_group_id, client_request_id, read_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered', ?, NULL, NULL, ?)`
      );
      const insertNotifStmt = sqlite.prepare(
        `INSERT INTO notifications (organization_id, user_id, type, title, message, is_read, metadata, created_at)
         VALUES (?, ?, 'message', ?, ?, 0, ?, ?)`
      );

      const chunkResult = sqlite.transaction(() => {
        let sentInChunk = 0;
        let skippedDuplicates = 0;
        let failedInChunk = 0;

        for (const sid of uniqueIds) {
          const stu = findStudentStmt.get(sid, user.organizationId) as
            | {
                id: number;
                user_id: number | null;
                class_id: number;
                division_id: number;
                is_active: number;
              }
            | undefined;

          // Verify student is active and strictly matches the bulk group's declared scope.
          if (!stu || !stu.is_active) {
            failedInChunk += 1;
            continue;
          }
          if (scopeType === 'class') {
            if (groupClassId !== null && stu.class_id !== groupClassId) {
              failedInChunk += 1;
              continue;
            }
            if (groupDivisionId !== null && stu.division_id !== groupDivisionId) {
              failedInChunk += 1;
              continue;
            }
          }

          const dup = checkDupStmt.get(groupId, stu.id) as { id: number } | undefined;
          if (dup) {
            skippedDuplicates += 1;
            continue;
          }

          const existingConv = findConvStmt.get(user.organizationId, user.id, stu.id) as
            | { id: number }
            | undefined;
          let conversationId: number;
          if (existingConv) {
            conversationId = existingConv.id;
            updateConvStmt.run(preview, nowSec, user.role, nowSec, conversationId);
          } else {
            const ins = insertConvStmt.run(
              user.organizationId,
              user.id,
              user.role,
              stu.id,
              preview,
              nowSec,
              user.role,
              nowSec,
              nowSec
            );
            conversationId = Number(ins.lastInsertRowid);
          }

          const messageUid = `msg_${crypto.randomBytes(12).toString('hex')}`;
          insertMsgStmt.run(
            messageUid,
            user.organizationId,
            conversationId,
            user.id,
            user.role,
            stu.id,
            content,
            groupId,
            nowSec
          );

          if (stu.user_id) {
            insertNotifStmt.run(
              user.organizationId,
              stu.user_id,
              `New message from ${user.fullName} (${roleLabel})`,
              preview,
              JSON.stringify({ conversationId }),
              nowSec
            );
          }

          sentInChunk += 1;
        }

        const totalDeliveredRow = sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM internal_messages WHERE bulk_group_id = ?')
          .get(groupId) as { cnt: number };
        const newSentCount = Number(totalDeliveredRow?.cnt || 0);
        const newFailedCount = Number(group.failed_count || 0) + failedInChunk;
        const totalRecipients = Number(group.total_recipients || 0);

        let nextStatus = 'sending';
        if (newSentCount >= totalRecipients && newFailedCount === 0) {
          nextStatus = 'completed';
        } else if (newSentCount + newFailedCount >= totalRecipients) {
          nextStatus = newSentCount > 0 ? 'partial' : 'failed';
        } else if (body.finalize === true) {
          nextStatus =
            newSentCount === 0 ? 'failed' : newSentCount < totalRecipients ? 'partial' : 'completed';
        }

        sqlite
          .prepare(
            `UPDATE bulk_message_groups
             SET sent_count = ?, failed_count = ?, status = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(newSentCount, newFailedCount, nextStatus, nowSec, groupId);

        const updated = sqlite
          .prepare('SELECT * FROM bulk_message_groups WHERE id = ? LIMIT 1')
          .get(groupId) as Record<string, unknown>;

        return { sentInChunk, skippedDuplicates, failedInChunk, updated };
      })();

      const u = chunkResult.updated;
      return res.json({
        processedInChunk: uniqueIds.length,
        sentInChunk: chunkResult.sentInChunk,
        skippedDuplicates: chunkResult.skippedDuplicates,
        failedInChunk: chunkResult.failedInChunk,
        group: {
          id: Number(u.id),
          groupUid: String(u.group_uid),
          senderUserId: Number(u.sender_user_id),
          senderName: user.fullName,
          senderRole: String(u.sender_role),
          scopeType: String(u.scope_type),
          classId: u.class_id ? Number(u.class_id) : null,
          divisionId: u.division_id ? Number(u.division_id) : null,
          targetLabel: String(u.target_label),
          content: String(u.content),
          totalRecipients: Number(u.total_recipients),
          sentCount: Number(u.sent_count),
          failedCount: Number(u.failed_count),
          status: String(u.status),
          createdAt: toIsoFromEpochSec(Number(u.created_at)) || new Date().toISOString(),
          updatedAt: toIsoFromEpochSec(Number(u.updated_at)) || new Date().toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Bulk chunk error:', err);
      return res.status(500).json({ error: 'Failed to deliver message batch' });
    }
  }
);

// 11. List bulk message history (Admin sees all in org, Teacher sees own only)
router.get('/bulk', requireRole('admin', 'teacher'), async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const sqlite = getSqliteClient();
    const where = ['b.organization_id = ?'];
    const params: unknown[] = [user.organizationId];
    if (user.role === 'teacher') {
      where.push('b.sender_user_id = ?');
      params.push(user.id);
    }

    const rows = sqlite
      .prepare(
        `SELECT b.*, u.full_name AS senderName
         FROM bulk_message_groups b
         INNER JOIN user_profiles u ON u.id = b.sender_user_id
         WHERE ${where.join(' AND ')}
         ORDER BY b.created_at DESC, b.id DESC
         LIMIT 100`
      )
      .all(...params) as Array<Record<string, unknown>>;

    return res.json({
      groups: rows.map((r) => ({
        id: Number(r.id),
        groupUid: String(r.group_uid),
        senderUserId: Number(r.sender_user_id),
        senderName: String(r.senderName || ''),
        senderRole: String(r.sender_role),
        scopeType: String(r.scope_type),
        classId: r.class_id ? Number(r.class_id) : null,
        divisionId: r.division_id ? Number(r.division_id) : null,
        targetLabel: String(r.target_label),
        content: String(r.content),
        totalRecipients: Number(r.total_recipients),
        sentCount: Number(r.sent_count),
        failedCount: Number(r.failed_count),
        status: String(r.status),
        createdAt: toIsoFromEpochSec(Number(r.created_at)) || new Date().toISOString(),
        updatedAt: toIsoFromEpochSec(Number(r.updated_at)) || new Date().toISOString(),
      })),
    });
  } catch (err) {
    console.error('Bulk history error:', err);
    return res.status(500).json({ error: 'Failed to load bulk message history' });
  }
});

export default router;
