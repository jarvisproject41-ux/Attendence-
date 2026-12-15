import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  classes,
  connectedSpreadsheets,
  divisions,
  googleConnections,
  importHistory,
  studentQrPasses,
  students,
  syncHistory,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../auth.ts';
import {
  createNotification,
  generateCode,
  generateOpaqueQrToken,
  logActivity,
} from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import {
  parseEmail,
  parseOptionalPositiveInt,
  parseRequiredText,
  sanitizeText,
  validateSpreadsheetId,
  ValidationError,
} from '../security/validation.ts';

const router = Router();
router.use(requireAuth);
router.use(requireRole('admin'));

function getGoogleTokenFromRequest(req: AuthRequest): string | null {
  const token = req.headers['x-google-access-token'];
  if (!token || typeof token !== 'string' || !token.trim()) return null;
  return token.trim();
}

router.get('/status', async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const [connection] = await db
      .select()
      .from(googleConnections)
      .where(
        and(
          eq(googleConnections.organizationId, authUser.organizationId),
          eq(googleConnections.status, 'connected')
        )
      )
      .orderBy(desc(googleConnections.updatedAt))
      .limit(1);

    const spreadsheets = await db
      .select()
      .from(connectedSpreadsheets)
      .where(eq(connectedSpreadsheets.organizationId, authUser.organizationId))
      .orderBy(desc(connectedSpreadsheets.createdAt));

    const history = await db
      .select()
      .from(syncHistory)
      .where(eq(syncHistory.organizationId, authUser.organizationId))
      .orderBy(desc(syncHistory.createdAt))
      .limit(20);

    const imports = await db
      .select()
      .from(importHistory)
      .where(eq(importHistory.organizationId, authUser.organizationId))
      .orderBy(desc(importHistory.createdAt))
      .limit(20);

    res.json({
      connection: connection || null,
      spreadsheets,
      syncHistory: history,
      importHistory: imports,
    });
  } catch (err) {
    console.error('Sheets status error:', err);
    res.status(500).json({ error: 'Failed to load Google Sheets status' });
  }
});

router.post('/connect', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      return res.status(400).json({
        error: 'No valid Google OAuth access token received. Complete Google Sign-In with Sheets permissions first.',
      });
    }

    // Verify token genuinely works against Google userinfo/drive before marking connected!
    const verifyRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${googleToken}` },
    });
    if (!verifyRes.ok) {
      return res.status(401).json({
        error: 'Google OAuth access token could not be verified. Please reconnect your Google account.',
      });
    }
    const info = (await verifyRes.json()) as { email?: string };
    const googleEmail = info.email || authUser.email;

    await db
      .update(googleConnections)
      .set({ status: 'disconnected', updatedAt: new Date() })
      .where(eq(googleConnections.organizationId, authUser.organizationId));

    const [created] = await db
      .insert(googleConnections)
      .values({
        organizationId: authUser.organizationId,
        userId: authUser.id,
        googleEmail,
        status: 'connected',
      })
      .returning();

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Google account connected',
      entityType: 'google_connection',
      entityId: created.id,
      referenceText: googleEmail,
      result: 'Connected',
    });

    res.json({ connection: created });
  } catch (err) {
    console.error('Sheets connect error:', err);
    res.status(500).json({ error: 'Failed to verify Google account connection' });
  }
});

router.post('/disconnect', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    await db
      .update(googleConnections)
      .set({ status: 'disconnected', updatedAt: new Date() })
      .where(eq(googleConnections.organizationId, authUser.organizationId));

    res.json({ ok: true });
  } catch (err) {
    console.error('Sheets disconnect error:', err);
    res.status(500).json({ error: 'Failed to disconnect Google account' });
  }
});

router.get('/spreadsheets', async (req: AuthRequest, res) => {
  try {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      return res.status(401).json({
        error: 'Google access token expired or missing. Reconnect your Google account to browse spreadsheets.',
      });
    }

    const q = encodeURIComponent(
      "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"
    );
    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=50`,
      { headers: { Authorization: `Bearer ${googleToken}` } }
    );
    const data = await driveRes.json();
    if (!driveRes.ok) {
      return res.status(driveRes.status).json({
        error: data?.error?.message || 'Failed to list Google Drive spreadsheets',
      });
    }

    res.json({ files: data.files || [] });
  } catch (err) {
    console.error('List spreadsheets error:', err);
    res.status(500).json({ error: 'Failed to fetch spreadsheets from Google Drive' });
  }
});

router.get('/spreadsheets/:spreadsheetId/meta', async (req: AuthRequest, res) => {
  try {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      return res.status(401).json({ error: 'Google access token required' });
    }
    const spreadsheetId = validateSpreadsheetId(req.params.spreadsheetId);
    const sheetsRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
      { headers: { Authorization: `Bearer ${googleToken}` } }
    );
    const data = await sheetsRes.json();
    if (!sheetsRes.ok) {
      return res.status(sheetsRes.status).json({
        error: data?.error?.message || 'Failed to read spreadsheet metadata',
      });
    }

    const title = data.properties?.title || 'Spreadsheet';
    const worksheets: string[] = (data.sheets || []).map(
      (s: { properties?: { title?: string } }) => s.properties?.title || 'Sheet1'
    );

    res.json({ title, worksheets });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Spreadsheet meta error:', err);
    res.status(500).json({ error: 'Failed to load worksheet tabs' });
  }
});

router.post('/spreadsheets/:spreadsheetId/preview', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      return res.status(401).json({ error: 'Google access token required' });
    }
    const spreadsheetId = validateSpreadsheetId(req.params.spreadsheetId);
    const { worksheetName } = req.body || {};
    const cleanWorksheetName = parseRequiredText(worksheetName, 'Worksheet name', 120);

    const range = encodeURIComponent(`'${cleanWorksheetName.replace(/'/g, "''")}'!A1:Z500`);
    const valuesRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}`,
      { headers: { Authorization: `Bearer ${googleToken}` } }
    );
    const data = await valuesRes.json();
    if (!valuesRes.ok) {
      return res.status(valuesRes.status).json({
        error: data?.error?.message || 'Failed to read worksheet values',
      });
    }

    const values: string[][] = data.values || [];
    if (values.length === 0) {
      return res.json({ headers: [], rows: [], existingRollNumbers: [] });
    }

    const headers = values[0].map((h) => String(h || '').trim());
    const dataRows = values.slice(1).filter((r) => r.some((cell) => String(cell || '').trim() !== ''));

    const existingStudents = await db
      .select({
        rollNumber: students.rollNumber,
        className: classes.name,
        divisionName: divisions.name,
      })
      .from(students)
      .innerJoin(classes, eq(students.classId, classes.id))
      .innerJoin(divisions, eq(students.divisionId, divisions.id))
      .where(eq(students.organizationId, authUser.organizationId));

    res.json({
      headers,
      rows: dataRows,
      existingRollNumbers: existingStudents,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Spreadsheet preview error:', err);
    res.status(500).json({ error: 'Failed to preview Google Sheet data' });
  }
});

router.post('/sync', sensitiveMutationLimiter, async (req: AuthRequest, res) => {
  try {
    const authUser = req.authUser!;
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      return res.status(401).json({ error: 'Google access token required to sync' });
    }

    const {
      spreadsheetId,
      spreadsheetName,
      worksheetName,
      columnMapping,
      defaultClassId,
      defaultDivisionId,
    } = req.body || {};

    if (!spreadsheetId || !worksheetName || !columnMapping?.fullName || !columnMapping?.rollNumber) {
      return res.status(400).json({
        error: 'Spreadsheet, worksheet, and mapping for Student Name and Roll Number are required',
      });
    }

    const validSpreadsheetId = validateSpreadsheetId(spreadsheetId);
    const cleanWorksheetName = parseRequiredText(worksheetName, 'Worksheet name', 120);
    const cleanSpreadsheetName = sanitizeText(spreadsheetName, 160) || 'Google Sheet';
    const parsedDefaultClassId = parseOptionalPositiveInt(defaultClassId, 'defaultClassId');
    const parsedDefaultDivisionId = parseOptionalPositiveInt(defaultDivisionId, 'defaultDivisionId');

    const range = encodeURIComponent(`'${cleanWorksheetName.replace(/'/g, "''")}'!A1:Z1000`);
    const valuesRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(validSpreadsheetId)}/values/${range}`,
      { headers: { Authorization: `Bearer ${googleToken}` } }
    );
    const data = await valuesRes.json();
    if (!valuesRes.ok) {
      return res.status(valuesRes.status).json({
        error: data?.error?.message || 'Failed to read spreadsheet rows',
      });
    }

    const values: string[][] = data.values || [];
    if (values.length < 2) {
      return res.status(400).json({ error: 'Selected worksheet has no student data rows' });
    }

    const headers = values[0].map((h) => String(h || '').trim());
    const idxOf = (colName?: string) => (colName ? headers.indexOf(colName) : -1);

    const nameIdx = idxOf(columnMapping.fullName);
    const rollIdx = idxOf(columnMapping.rollNumber);
    const classIdx = idxOf(columnMapping.className);
    const divIdx = idxOf(columnMapping.divisionName);
    const emailIdx = idxOf(columnMapping.email);
    const phoneIdx = idxOf(columnMapping.phone);

    if (nameIdx === -1 || rollIdx === -1) {
      return res.status(400).json({ error: 'Mapped Name or Roll Number column not found in header' });
    }

    const orgClasses = await db
      .select()
      .from(classes)
      .where(eq(classes.organizationId, authUser.organizationId));
    const orgDivs = await db
      .select()
      .from(divisions)
      .where(eq(divisions.organizationId, authUser.organizationId));

    const validDefaultClassId =
      parsedDefaultClassId && orgClasses.some((c) => c.id === parsedDefaultClassId)
        ? parsedDefaultClassId
        : null;
    const validDefaultDivId =
      parsedDefaultDivisionId && orgDivs.some((d) => d.id === parsedDefaultDivisionId)
        ? parsedDefaultDivisionId
        : null;

    const existingStudents = await db
      .select({
        rollNumber: students.rollNumber,
        classId: students.classId,
        divisionId: students.divisionId,
      })
      .from(students)
      .where(eq(students.organizationId, authUser.organizationId));
    const existingKeys = new Set(
      existingStudents.map((s) => `${s.classId}:${s.divisionId}:${s.rollNumber}`)
    );

    let importedCount = 0;
    let duplicateCount = 0;
    let errorCount = 0;
    const errorMessages: string[] = [];

    for (let i = 1; i < values.length; i++) {
      const row = values[i];
      const fullName = sanitizeText(row[nameIdx], 120);
      const rollNumber = sanitizeText(row[rollIdx], 40);
      if (!fullName || !rollNumber) {
        errorCount++;
        errorMessages.push(`Row ${i + 1}: Missing Name or Roll Number`);
        continue;
      }

      let targetClassId = validDefaultClassId;
      if (classIdx !== -1 && row[classIdx]) {
        const clsName = sanitizeText(row[classIdx], 80).toLowerCase();
        const found = orgClasses.find((c) => c.name.toLowerCase() === clsName);
        if (found) targetClassId = found.id;
      }
      if (!targetClassId && orgClasses.length > 0) targetClassId = orgClasses[0].id;
      if (!targetClassId) {
        errorCount++;
        errorMessages.push(`Row ${i + 1}: No matching class for ${fullName}`);
        continue;
      }

      let targetDivId = validDefaultDivId;
      if (divIdx !== -1 && row[divIdx]) {
        const dName = sanitizeText(row[divIdx], 40).toLowerCase();
        const found = orgDivs.find(
          (d) => d.classId === targetClassId && d.name.toLowerCase() === dName
        );
        if (found) targetDivId = found.id;
      }
      if (!targetDivId) {
        const firstDiv = orgDivs.find((d) => d.classId === targetClassId);
        if (firstDiv) targetDivId = firstDiv.id;
      }
      if (!targetDivId) {
        errorCount++;
        errorMessages.push(`Row ${i + 1}: No division found for ${fullName}`);
        continue;
      }

      const key = `${targetClassId}:${targetDivId}:${rollNumber}`;
      if (existingKeys.has(key)) {
        duplicateCount++;
        continue;
      }
      existingKeys.add(key);

      let cleanRowEmail = '';
      if (emailIdx !== -1 && row[emailIdx]) {
        try {
          cleanRowEmail = parseEmail(row[emailIdx], false);
        } catch {
          cleanRowEmail = '';
        }
      }

      const [created] = await db
        .insert(students)
        .values({
          organizationId: authUser.organizationId,
          studentCode: generateCode('STU'),
          fullName,
          rollNumber,
          classId: targetClassId,
          divisionId: targetDivId,
          email: cleanRowEmail,
          phone: phoneIdx !== -1 ? sanitizeText(row[phoneIdx], 40) : '',
          photoConsent: false,
          isDemo: false,
        })
        .returning();

      const qr = generateOpaqueQrToken();
      await db.insert(studentQrPasses).values({
        organizationId: authUser.organizationId,
        studentId: created.id,
        tokenHash: qr.tokenHash,
        tokenValue: qr.tokenValue,
        status: 'active',
      });

      importedCount++;
    }

    const [connection] = await db
      .select()
      .from(googleConnections)
      .where(
        and(
          eq(googleConnections.organizationId, authUser.organizationId),
          eq(googleConnections.status, 'connected')
        )
      )
      .limit(1);

    const [sheetRec] = await db
      .insert(connectedSpreadsheets)
      .values({
        organizationId: authUser.organizationId,
        connectionId: connection?.id || null,
        spreadsheetId: validSpreadsheetId,
        spreadsheetName: cleanSpreadsheetName,
        worksheetName: cleanWorksheetName,
        columnMapping,
        lastSyncedAt: new Date(),
        status: 'active',
      })
      .returning();

    const status = errorCount > 0 && importedCount === 0 ? 'failed' : errorCount > 0 ? 'partial' : 'success';

    await db.insert(syncHistory).values({
      organizationId: authUser.organizationId,
      spreadsheetRecordId: sheetRec.id,
      userId: authUser.id,
      rowsSynced: importedCount,
      duplicateCount,
      errorCount,
      status,
      errorLog: errorMessages.join('\n'),
    });

    await db.insert(importHistory).values({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      source: 'google_sheets',
      fileName: `${cleanSpreadsheetName || validSpreadsheetId} (${cleanWorksheetName})`,
      totalRows: values.length - 1,
      importedCount,
      skippedCount: duplicateCount,
      errorCount,
      errors: errorMessages,
    });

    await logActivity({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      userName: authUser.fullName,
      action: 'Google Sheets synchronized',
      entityType: 'google_sheets',
      entityId: sheetRec.id,
      referenceText: `${cleanSpreadsheetName || validSpreadsheetId} · ${importedCount} imported`,
      result: status,
    });

    await createNotification({
      organizationId: authUser.organizationId,
      userId: authUser.id,
      type: 'sheets_sync',
      title: 'Google Sheets Sync Complete',
      message: `Synced ${importedCount} student(s) from "${cleanSpreadsheetName || validSpreadsheetId}". ${duplicateCount} duplicate(s) skipped, ${errorCount} error(s).`,
    });

    res.json({
      importedCount,
      duplicateCount,
      errorCount,
      errors: errorMessages,
      status,
    });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Google Sheets sync error:', err);
    res.status(500).json({ error: 'Failed to synchronize Google Sheet' });
  }
});

export default router;
