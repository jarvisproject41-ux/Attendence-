import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  attendanceRecords,
  attendanceSessions,
  classSchedules,
  classes,
  divisions,
  studentPhotos,
  studentQrPasses,
  students,
  subjects,
  teacherAssignments,
  teachers,
} from '../db/schema.ts';
import {
  buildAvatarDataUri,
  generateOpaqueQrToken,
  logActivity,
  todayIsoDate,
} from './helpers.ts';

export interface DemoStudentSeed {
  className: 'Class 10' | 'Class 9' | 'Class 11 Science';
  divisionName: 'A' | 'B';
  rollNumber: string;
  fullName: string;
  email: string;
  phone: string;
  guardianName: string;
  guardianContact: string;
  bg: string;
  fg: string;
  initials: string;
  present?: boolean;
}

const AVATAR_PALETTE = [
  { bg: '#F3F4F6', fg: '#111827' },
  { bg: '#EEF2FF', fg: '#3730A3' },
  { bg: '#ECFDF5', fg: '#065F46' },
  { bg: '#FEF3C7', fg: '#92400E' },
  { bg: '#F3E8FF', fg: '#6B21A8' },
  { bg: '#E0F2FE', fg: '#075985' },
  { bg: '#FFE4E6', fg: '#9F1239' },
  { bg: '#FCE7F3', fg: '#9D174D' },
];

function makeInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function buildStudentEntry(
  className: DemoStudentSeed['className'],
  divisionName: DemoStudentSeed['divisionName'],
  rollNumber: string,
  fullName: string,
  guardianName: string,
  idx: number,
  options?: { bg?: string; fg?: string; present?: boolean }
): DemoStudentSeed {
  const slug = fullName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  const palette = AVATAR_PALETTE[idx % AVATAR_PALETTE.length];
  const phoneSuffix = String(10101 + idx).padStart(5, '0');
  const guardianSuffix = String(20101 + idx).padStart(5, '0');
  return {
    className,
    divisionName,
    rollNumber,
    fullName,
    email: `${slug}@demo.datapilot.edu`,
    phone: `+91 98100 ${phoneSuffix}`,
    guardianName,
    guardianContact: `+91 98100 ${guardianSuffix}`,
    bg: options?.bg || palette.bg,
    fg: options?.fg || palette.fg,
    initials: makeInitials(fullName),
    present: options?.present ?? false,
  };
}

export const DEMO_STUDENTS_CATALOG: DemoStudentSeed[] = [
  // Class 10 — Division A (9 students: 101-109, preserving original 101-105)
  buildStudentEntry('Class 10', 'A', '101', 'Aarav Sharma', 'Rajesh Sharma', 0, {
    bg: '#F3F4F6',
    fg: '#111827',
    present: true,
  }),
  buildStudentEntry('Class 10', 'A', '102', 'Priya Nair', 'Lakshmi Nair', 1, {
    bg: '#EEF2FF',
    fg: '#3730A3',
    present: true,
  }),
  buildStudentEntry('Class 10', 'A', '103', 'Rohan Kulkarni', 'Suresh Kulkarni', 2, {
    bg: '#ECFDF5',
    fg: '#065F46',
  }),
  buildStudentEntry('Class 10', 'A', '104', 'Ananya Verma', 'Deepak Verma', 3, {
    bg: '#FEF3C7',
    fg: '#92400E',
  }),
  buildStudentEntry('Class 10', 'A', '105', 'Kabir Mehta', 'Neha Mehta', 4, {
    bg: '#F3E8FF',
    fg: '#6B21A8',
  }),
  buildStudentEntry('Class 10', 'A', '106', 'Diya Chatterjee', 'Subir Chatterjee', 5),
  buildStudentEntry('Class 10', 'A', '107', 'Vivaan Joshi', 'Manish Joshi', 6),
  buildStudentEntry('Class 10', 'A', '108', 'Ishita Reddy', 'Srinivas Reddy', 7),
  buildStudentEntry('Class 10', 'A', '109', 'Aditya Deshpande', 'Prakash Deshpande', 8),

  // Class 10 — Division B (9 students: 110-118)
  buildStudentEntry('Class 10', 'B', '110', 'Sneha Iyer', 'Venkatesh Iyer', 9),
  buildStudentEntry('Class 10', 'B', '111', 'Arjun Malhotra', 'Vikram Malhotra', 10),
  buildStudentEntry('Class 10', 'B', '112', 'Meera Pillai', 'Ramesh Pillai', 11),
  buildStudentEntry('Class 10', 'B', '113', 'Devansh Gupta', 'Sanjay Gupta', 12),
  buildStudentEntry('Class 10', 'B', '114', 'Kavya Menon', 'Anil Menon', 13),
  buildStudentEntry('Class 10', 'B', '115', 'Siddharth Rao', 'Narayan Rao', 14),
  buildStudentEntry('Class 10', 'B', '116', 'Tanvi Bansal', 'Alok Bansal', 15),
  buildStudentEntry('Class 10', 'B', '117', 'Pranav Tiwari', 'Ashok Tiwari', 16),
  buildStudentEntry('Class 10', 'B', '118', 'Nandini Bose', 'Debashis Bose', 17),

  // Class 9 — Division A (9 students: 901-909)
  buildStudentEntry('Class 9', 'A', '901', 'Reyansh Agarwal', 'Amit Agarwal', 18),
  buildStudentEntry('Class 9', 'A', '902', 'Saanvi Kapoor', 'Ritu Kapoor', 19),
  buildStudentEntry('Class 9', 'A', '903', 'Vihaan Patil', 'Nitin Patil', 20),
  buildStudentEntry('Class 9', 'A', '904', 'Myra Sengupta', 'Anirban Sengupta', 21),
  buildStudentEntry('Class 9', 'A', '905', 'Atharv Saxena', 'Vivek Saxena', 22),
  buildStudentEntry('Class 9', 'A', '906', 'Aadhya Mishra', 'Pankaj Mishra', 23),
  buildStudentEntry('Class 9', 'A', '907', 'Kian Choudhary', 'Harish Choudhary', 24),
  buildStudentEntry('Class 9', 'A', '908', 'Rhea Banerjee', 'Soumya Banerjee', 25),
  buildStudentEntry('Class 9', 'A', '909', 'Yashwant Gokhale', 'Milind Gokhale', 26),

  // Class 9 — Division B (9 students: 910-918)
  buildStudentEntry('Class 9', 'B', '910', 'Ira Deshmukh', 'Swapnil Deshmukh', 27),
  buildStudentEntry('Class 9', 'B', '911', 'Shaurya Chauhan', 'Rajendra Chauhan', 28),
  buildStudentEntry('Class 9', 'B', '912', 'Zoya Siddiqui', 'Imran Siddiqui', 29),
  buildStudentEntry('Class 9', 'B', '913', 'Lakshya Bhatia', 'Gaurav Bhatia', 30),
  buildStudentEntry('Class 9', 'B', '914', 'Navya Hegde', 'Kiran Hegde', 31),
  buildStudentEntry('Class 9', 'B', '915', 'Rudra Tripathi', 'Rakesh Tripathi', 32),
  buildStudentEntry('Class 9', 'B', '916', 'Pari Mukherjee', 'Arindam Mukherjee', 33),
  buildStudentEntry('Class 9', 'B', '917', 'Dhruv Khanna', 'Sumit Khanna', 34),
  buildStudentEntry('Class 9', 'B', '918', 'Anvi Krishnan', 'Balaji Krishnan', 35),

  // Class 11 Science — Division A (9 students: 1101-1109)
  buildStudentEntry('Class 11 Science', 'A', '1101', 'Aryan Bhardwaj', 'Manoj Bhardwaj', 36),
  buildStudentEntry('Class 11 Science', 'A', '1102', 'Shreya Subramanian', 'Karthik Subramanian', 37),
  buildStudentEntry('Class 11 Science', 'A', '1103', 'Kushagra Srivastava', 'Alok Srivastava', 38),
  buildStudentEntry('Class 11 Science', 'A', '1104', 'Niharika Rao', 'Madhav Rao', 39),
  buildStudentEntry('Class 11 Science', 'A', '1105', 'Harshvardhan Singh', 'Mahendra Singh', 40),
  buildStudentEntry('Class 11 Science', 'A', '1106', 'Aishwarya Kamat', 'Uday Kamat', 41),
  buildStudentEntry('Class 11 Science', 'A', '1107', 'Omkar Sawant', 'Sachin Sawant', 42),
  buildStudentEntry('Class 11 Science', 'A', '1108', 'Palak Mathur', 'Nikhil Mathur', 43),
  buildStudentEntry('Class 11 Science', 'A', '1109', 'Tejas Venkataraman', 'Suresh Venkataraman', 44),

  // Class 11 Science — Division B (9 students: 1110-1118)
  buildStudentEntry('Class 11 Science', 'B', '1110', 'Ritika Das', 'Tapan Das', 45),
  buildStudentEntry('Class 11 Science', 'B', '1111', 'Nikhil Choudhury', 'Pradip Choudhury', 46),
  buildStudentEntry('Class 11 Science', 'B', '1112', 'Aditi Thakur', 'Sanjeev Thakur', 47),
  buildStudentEntry('Class 11 Science', 'B', '1113', 'Varun Nambiar', 'Gopal Nambiar', 48),
  buildStudentEntry('Class 11 Science', 'B', '1114', 'Manya Ahuja', 'Tarun Ahuja', 49),
  buildStudentEntry('Class 11 Science', 'B', '1115', 'Parthiban Natarajan', 'Senthil Natarajan', 50),
  buildStudentEntry('Class 11 Science', 'B', '1116', 'Srishti Pandey', 'Vinod Pandey', 51),
  buildStudentEntry('Class 11 Science', 'B', '1117', 'Rishabh Jain', 'Kamal Jain', 52),
  buildStudentEntry('Class 11 Science', 'B', '1118', 'Bhavya Shetty', 'Naveen Shetty', 53),
];

export async function backfillMissingDemoStudents(
  organizationId: number,
  actorUserId: number | null = null
) {
  const orgClasses = await db
    .select()
    .from(classes)
    .where(eq(classes.organizationId, organizationId));

  const orgDivisions = await db
    .select()
    .from(divisions)
    .where(eq(divisions.organizationId, organizationId));

  const existingStudents = await db
    .select({
      id: students.id,
      studentCode: students.studentCode,
      classId: students.classId,
      divisionId: students.divisionId,
      rollNumber: students.rollNumber,
      fullName: students.fullName,
    })
    .from(students)
    .where(eq(students.organizationId, organizationId));

  const existingCodes = new Set(existingStudents.map((s) => s.studentCode));
  const existingRollKeys = new Set(
    existingStudents.map((s) => `${s.classId}:${s.divisionId}:${s.rollNumber}`)
  );
  const existingNameKeys = new Set(
    existingStudents.map((s) => `${s.classId}:${s.fullName.trim().toLowerCase()}`)
  );

  let insertedCount = 0;
  let skippedCount = 0;

  for (const s of DEMO_STUDENTS_CATALOG) {
    const targetClass = orgClasses.find(
      (c) => c.name.trim().toLowerCase() === s.className.toLowerCase() && c.isDemo
    );
    if (!targetClass) {
      skippedCount++;
      continue;
    }

    const targetDivision = orgDivisions.find(
      (d) =>
        d.classId === targetClass.id &&
        d.name.trim().toLowerCase() === s.divisionName.toLowerCase()
    );
    if (!targetDivision) {
      skippedCount++;
      continue;
    }

    const studentCode = `STU-DEMO-${s.rollNumber}`;
    const rollKey = `${targetClass.id}:${targetDivision.id}:${s.rollNumber}`;
    const nameKey = `${targetClass.id}:${s.fullName.trim().toLowerCase()}`;

    if (
      existingCodes.has(studentCode) ||
      existingRollKeys.has(rollKey) ||
      existingNameKeys.has(nameKey)
    ) {
      skippedCount++;
      continue;
    }

    const [createdStudent] = await db
      .insert(students)
      .values({
        organizationId,
        studentCode,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        classId: targetClass.id,
        divisionId: targetDivision.id,
        email: s.email,
        phone: s.phone,
        guardianName: s.guardianName,
        guardianContact: s.guardianContact,
        admissionNumber: `ADM-2026-${s.rollNumber}`,
        photoConsent: true,
        photoConsentAt: new Date(),
        isDemo: true,
      })
      .returning();

    await db.insert(studentPhotos).values({
      organizationId,
      studentId: createdStudent.id,
      mimeType: 'image/svg+xml',
      imageData: buildAvatarDataUri(s.initials, s.bg, s.fg),
      consentGiven: true,
      consentBy: s.guardianName,
      retentionDays: 365,
      capturedByUserId: actorUserId,
    });

    const qr = generateOpaqueQrToken();
    await db.insert(studentQrPasses).values({
      organizationId,
      studentId: createdStudent.id,
      tokenHash: qr.tokenHash,
      tokenValue: qr.tokenValue,
      status: 'active',
    });

    existingCodes.add(studentCode);
    existingRollKeys.add(rollKey);
    existingNameKeys.add(nameKey);
    insertedCount++;
  }

  return { insertedCount, skippedCount };
}

export async function seedDemoDataset(organizationId: number, userId: number, userName: string) {
  const existingDemoClasses = await db
    .select()
    .from(classes)
    .where(eq(classes.organizationId, organizationId));

  if (existingDemoClasses.some((c) => c.isDemo)) {
    return { alreadySeeded: true };
  }

  const demoClassDefs = [
    { name: 'Class 10', capacity: 120, description: 'Secondary Board Batch (Demo)' },
    { name: 'Class 9', capacity: 120, description: 'Foundation Batch (Demo)' },
    { name: 'Class 11 Science', capacity: 90, description: 'Physics, Chemistry & Math (Demo)' },
  ];

  const createdClasses: Array<{
    id: number;
    name: string;
    divisions: Array<{ id: number; name: string }>;
  }> = [];

  for (const def of demoClassDefs) {
    const [cls] = await db
      .insert(classes)
      .values({
        organizationId,
        name: def.name,
        academicYear: '2026-2027',
        capacity: def.capacity,
        description: def.description,
        isDemo: true,
      })
      .returning();

    const divList: Array<{ id: number; name: string }> = [];
    for (const divName of ['A', 'B']) {
      const [div] = await db
        .insert(divisions)
        .values({
          organizationId,
          classId: cls.id,
          name: divName,
          capacity: 40,
        })
        .returning();
      divList.push({ id: div.id, name: div.name });
    }
    createdClasses.push({ id: cls.id, name: cls.name, divisions: divList });
  }

  const subjectNames = ['Mathematics', 'Physics', 'English Literature', 'Computer Science'];
  for (const sName of subjectNames) {
    await db
      .insert(subjects)
      .values({
        organizationId,
        name: sName,
        code: sName.slice(0, 3).toUpperCase(),
      })
      .onConflictDoNothing();
  }

  const [teacher1] = await db
    .insert(teachers)
    .values({
      organizationId,
      teacherCode: 'TCH-DEMO-01',
      fullName: 'Dr. Meera Deshmukh',
      email: 'meera.deshmukh@demo.datapilot.edu',
      phone: '+91 98201 11201',
      subjectsList: ['Mathematics', 'Physics'],
      isDemo: true,
    })
    .returning();

  const [teacher2] = await db
    .insert(teachers)
    .values({
      organizationId,
      teacherCode: 'TCH-DEMO-02',
      fullName: 'Prof. Arjun Krishnan',
      email: 'arjun.krishnan@demo.datapilot.edu',
      phone: '+91 98201 11202',
      subjectsList: ['Computer Science', 'English Literature'],
      isDemo: true,
    })
    .returning();

  const class10 = createdClasses[0];
  const class9 = createdClasses[1];

  await db.insert(teacherAssignments).values([
    {
      organizationId,
      teacherId: teacher1.id,
      classId: class10.id,
      divisionId: class10.divisions[0].id,
      subjectName: 'Mathematics',
      isClassTeacher: true,
    },
    {
      organizationId,
      teacherId: teacher2.id,
      classId: class10.id,
      divisionId: class10.divisions[1].id,
      subjectName: 'Computer Science',
      isClassTeacher: true,
    },
    {
      organizationId,
      teacherId: teacher1.id,
      classId: class9.id,
      divisionId: class9.divisions[0].id,
      subjectName: 'Physics',
      isClassTeacher: false,
    },
  ]);

  const today = todayIsoDate();
  const [session] = await db
    .insert(attendanceSessions)
    .values({
      organizationId,
      classId: class10.id,
      divisionId: class10.divisions[0].id,
      attendanceDate: today,
      qrSessionToken: `dp_cls_${class10.id}_${class10.divisions[0].id}_${today}`,
      createdByUserId: userId,
    })
    .returning();

  for (const s of DEMO_STUDENTS_CATALOG) {
    const targetClass = createdClasses.find((c) => c.name === s.className);
    const targetDiv = targetClass?.divisions.find((d) => d.name === s.divisionName);
    if (!targetClass || !targetDiv) continue;

    const [createdStudent] = await db
      .insert(students)
      .values({
        organizationId,
        studentCode: `STU-DEMO-${s.rollNumber}`,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        classId: targetClass.id,
        divisionId: targetDiv.id,
        email: s.email,
        phone: s.phone,
        guardianName: s.guardianName,
        guardianContact: s.guardianContact,
        admissionNumber: `ADM-2026-${s.rollNumber}`,
        photoConsent: true,
        photoConsentAt: new Date(),
        isDemo: true,
      })
      .returning();

    await db.insert(studentPhotos).values({
      organizationId,
      studentId: createdStudent.id,
      mimeType: 'image/svg+xml',
      imageData: buildAvatarDataUri(s.initials, s.bg, s.fg),
      consentGiven: true,
      consentBy: s.guardianName,
      retentionDays: 365,
      capturedByUserId: userId,
    });

    const qr = generateOpaqueQrToken();
    await db.insert(studentQrPasses).values({
      organizationId,
      studentId: createdStudent.id,
      tokenHash: qr.tokenHash,
      tokenValue: qr.tokenValue,
      status: 'active',
    });

    if (s.present && targetClass.id === class10.id && targetDiv.id === class10.divisions[0].id) {
      await db.insert(attendanceRecords).values({
        organizationId,
        sessionId: session.id,
        studentId: createdStudent.id,
        classId: targetClass.id,
        divisionId: targetDiv.id,
        attendanceDate: today,
        status: 'present',
        checkInTime: new Date(),
        verificationMethod: 'qr_photo_verification',
        verificationStatus: 'verified',
        markedByUserId: userId,
        teacherId: teacher1.id,
        isDemo: true,
      });
    }
  }

  // Timetable entries for today and weekdays
  const todayWeekday = new Date().getDay();
  const weekdaysToSeed = Array.from(new Set([1, 2, 3, 4, 5, todayWeekday === 0 ? 1 : todayWeekday]));
  for (const wd of weekdaysToSeed) {
    await db.insert(classSchedules).values([
      {
        organizationId,
        classId: class10.id,
        divisionId: class10.divisions[0].id,
        subjectName: 'Mathematics',
        teacherId: teacher1.id,
        weekday: wd,
        startTime: '09:00',
        endTime: '09:50',
        roomNumber: 'Room 204',
        isDemo: true,
      },
      {
        organizationId,
        classId: class10.id,
        divisionId: class10.divisions[0].id,
        subjectName: 'Computer Science',
        teacherId: teacher2.id,
        weekday: wd,
        startTime: '10:00',
        endTime: '10:50',
        roomNumber: 'Lab 02',
        isDemo: true,
      },
    ]);
  }

  await logActivity({
    organizationId,
    userId,
    userName,
    action: 'Demo dataset initialized',
    entityType: 'organization',
    entityId: organizationId,
    referenceText: `3 demo classes, 2 demo teachers, ${DEMO_STUDENTS_CATALOG.length} demo students`,
    result: 'Success',
  });

  return { alreadySeeded: false };
}
