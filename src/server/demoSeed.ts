import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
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
import { generateOpaqueQrToken, logActivity } from './helpers.ts';
import { buildStudentPortraitDataUri, type PortraitGender } from './portraitGenerator.ts';

export interface CompleteStudentSeed {
  studentCode: string;
  admissionNumber: string;
  className: string;
  sectionName: 'A' | 'B' | 'C';
  rollNumber: string;
  fullName: string;
  gender: PortraitGender;
  dateOfBirth: string;
  admissionDate: string;
  bloodGroup: string;
  fatherName: string;
  motherName: string;
  guardianName: string;
  guardianContact: string;
  alternateMobile: string;
  whatsappNumber: string;
  emergencyContact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  state: string;
  pinCode: string;
  isActive: boolean;
  seedIndex: number;
}

interface RawSeedTuple {
  classNum: number;
  sectionName: 'A' | 'B' | 'C';
  rollNumber: string;
  fullName: string;
  gender: 'Male' | 'Female';
  fatherName: string;
  motherName: string;
  bloodGroup: string;
  dobMonthDay: string;
  cityIdx: number;
}

const CITY_LOCATIONS = [
  { city: 'Pune', state: 'Maharashtra', pinPrefix: '4110', streets: ['MG Road', 'FC Road', 'Kothrud Main Road', 'Baner Link Road'] },
  { city: 'Bengaluru', state: 'Karnataka', pinPrefix: '5600', streets: ['Indiranagar 12th Main', 'Jayanagar 4th Block', 'Malleshwaram Cross', 'Koramangala 6th Block'] },
  { city: 'Hyderabad', state: 'Telangana', pinPrefix: '5000', streets: ['Banjara Hills Road', 'Jubilee Hills Lane', 'Madhapur Avenue', 'Begumpet Main Road'] },
  { city: 'Jaipur', state: 'Rajasthan', pinPrefix: '3020', streets: ['Malviya Nagar Sector 4', 'Vaishali Nagar Marg', 'C-Scheme Lane', 'Mansarovar Path'] },
  { city: 'Ahmedabad', state: 'Gujarat', pinPrefix: '3800', streets: ['Navrangpura Park', 'Satellite Road', 'Prahlad Nagar Avenue', 'Vastrapur Lake Road'] },
  { city: 'Lucknow', state: 'Uttar Pradesh', pinPrefix: '2260', streets: ['Gomti Nagar Block B', 'Hazratganj Lane', 'Aliganj Sector C', 'Indira Nagar Road'] },
  { city: 'Chennai', state: 'Tamil Nadu', pinPrefix: '6000', streets: ['Adyar 2nd Avenue', 'Anna Nagar West', 'Velachery Main Road', 'Mylapore Tank Street'] },
  { city: 'Kolkata', state: 'West Bengal', pinPrefix: '7000', streets: ['Salt Lake Sector II', 'Ballygunge Circular', 'Park Circus Lane', 'New Alipore Block G'] },
];

// 50 fictional sample students distributed cleanly across Class 1 to Class 10 and Sections A, B, C
const RAW_STUDENTS_50: RawSeedTuple[] = [
  // Class 1 (5 students: 2 in A, 2 in B, 1 in C)
  { classNum: 1, sectionName: 'A', rollNumber: '101', fullName: 'Aarav Kulkarni', gender: 'Male', fatherName: 'Nitin Kulkarni', motherName: 'Snehal Kulkarni', bloodGroup: 'O+', dobMonthDay: '03-14', cityIdx: 0 },
  { classNum: 1, sectionName: 'A', rollNumber: '102', fullName: 'Ananya Nair', gender: 'Female', fatherName: 'Ramesh Nair', motherName: 'Divya Nair', bloodGroup: 'A+', dobMonthDay: '07-22', cityIdx: 6 },
  { classNum: 1, sectionName: 'B', rollNumber: '103', fullName: 'Vivaan Deshpande', gender: 'Male', fatherName: 'Prakash Deshpande', motherName: 'Meera Deshpande', bloodGroup: 'B+', dobMonthDay: '11-05', cityIdx: 0 },
  { classNum: 1, sectionName: 'B', rollNumber: '104', fullName: 'Saanvi Sharma', gender: 'Female', fatherName: 'Rajesh Sharma', motherName: 'Pooja Sharma', bloodGroup: 'AB+', dobMonthDay: '01-19', cityIdx: 3 },
  { classNum: 1, sectionName: 'C', rollNumber: '105', fullName: 'Reyansh Patel', gender: 'Male', fatherName: 'Kiran Patel', motherName: 'Bhavna Patel', bloodGroup: 'O+', dobMonthDay: '09-28', cityIdx: 4 },

  // Class 2 (5 students)
  { classNum: 2, sectionName: 'A', rollNumber: '201', fullName: 'Diya Chatterjee', gender: 'Female', fatherName: 'Subir Chatterjee', motherName: 'Rina Chatterjee', bloodGroup: 'A+', dobMonthDay: '05-11', cityIdx: 7 },
  { classNum: 2, sectionName: 'A', rollNumber: '202', fullName: 'Vihaan Joshi', gender: 'Male', fatherName: 'Manish Joshi', motherName: 'Kavita Joshi', bloodGroup: 'B+', dobMonthDay: '08-03', cityIdx: 3 },
  { classNum: 2, sectionName: 'B', rollNumber: '203', fullName: 'Myra Reddy', gender: 'Female', fatherName: 'Srinivas Reddy', motherName: 'Lakshmi Reddy', bloodGroup: 'O-', dobMonthDay: '12-17', cityIdx: 2 },
  { classNum: 2, sectionName: 'B', rollNumber: '204', fullName: 'Atharv Verma', gender: 'Male', fatherName: 'Deepak Verma', motherName: 'Sunita Verma', bloodGroup: 'A-', dobMonthDay: '02-26', cityIdx: 5 },
  { classNum: 2, sectionName: 'C', rollNumber: '205', fullName: 'Aadhya Iyer', gender: 'Female', fatherName: 'Venkatesh Iyer', motherName: 'Revathi Iyer', bloodGroup: 'B+', dobMonthDay: '06-09', cityIdx: 6 },

  // Class 3 (5 students)
  { classNum: 3, sectionName: 'A', rollNumber: '301', fullName: 'Kabir Mehta', gender: 'Male', fatherName: 'Sanjay Mehta', motherName: 'Neha Mehta', bloodGroup: 'O+', dobMonthDay: '04-16', cityIdx: 4 },
  { classNum: 3, sectionName: 'A', rollNumber: '302', fullName: 'Ishita Banerjee', gender: 'Female', fatherName: 'Soumya Banerjee', motherName: 'Anindita Banerjee', bloodGroup: 'AB+', dobMonthDay: '10-21', cityIdx: 7 },
  { classNum: 3, sectionName: 'B', rollNumber: '303', fullName: 'Kian Choudhary', gender: 'Male', fatherName: 'Harish Choudhary', motherName: 'Rekha Choudhary', bloodGroup: 'B+', dobMonthDay: '07-04', cityIdx: 3 },
  { classNum: 3, sectionName: 'B', rollNumber: '304', fullName: 'Rhea Menon', gender: 'Female', fatherName: 'Anil Menon', motherName: 'Shobha Menon', bloodGroup: 'A+', dobMonthDay: '11-12', cityIdx: 1 },
  { classNum: 3, sectionName: 'C', rollNumber: '305', fullName: 'Shaurya Chauhan', gender: 'Male', fatherName: 'Rajendra Chauhan', motherName: 'Seema Chauhan', bloodGroup: 'O+', dobMonthDay: '01-30', cityIdx: 5 },

  // Class 4 (5 students)
  { classNum: 4, sectionName: 'A', rollNumber: '401', fullName: 'Navya Hegde', gender: 'Female', fatherName: 'Kiran Hegde', motherName: 'Vandana Hegde', bloodGroup: 'A+', dobMonthDay: '03-23', cityIdx: 1 },
  { classNum: 4, sectionName: 'A', rollNumber: '402', fullName: 'Devansh Gupta', gender: 'Male', fatherName: 'Alok Gupta', motherName: 'Ritu Gupta', bloodGroup: 'B+', dobMonthDay: '08-15', cityIdx: 5 },
  { classNum: 4, sectionName: 'B', rollNumber: '403', fullName: 'Ira Deshmukh', gender: 'Female', fatherName: 'Swapnil Deshmukh', motherName: 'Pallavi Deshmukh', bloodGroup: 'O+', dobMonthDay: '05-29', cityIdx: 0 },
  { classNum: 4, sectionName: 'B', rollNumber: '404', fullName: 'Lakshya Bhatia', gender: 'Male', fatherName: 'Gaurav Bhatia', motherName: 'Sonal Bhatia', bloodGroup: 'AB-', dobMonthDay: '09-07', cityIdx: 3 },
  { classNum: 4, sectionName: 'C', rollNumber: '405', fullName: 'Pari Mukherjee', gender: 'Female', fatherName: 'Arindam Mukherjee', motherName: 'Moumita Mukherjee', bloodGroup: 'B-', dobMonthDay: '12-01', cityIdx: 7 },

  // Class 5 (5 students)
  { classNum: 5, sectionName: 'A', rollNumber: '501', fullName: 'Rudra Tripathi', gender: 'Male', fatherName: 'Rakesh Tripathi', motherName: 'Archana Tripathi', bloodGroup: 'O+', dobMonthDay: '02-11', cityIdx: 5 },
  { classNum: 5, sectionName: 'A', rollNumber: '502', fullName: 'Anvi Krishnan', gender: 'Female', fatherName: 'Balaji Krishnan', motherName: 'Vidya Krishnan', bloodGroup: 'A+', dobMonthDay: '06-18', cityIdx: 6 },
  { classNum: 5, sectionName: 'B', rollNumber: '503', fullName: 'Dhruv Khanna', gender: 'Male', fatherName: 'Sumit Khanna', motherName: 'Nidhi Khanna', bloodGroup: 'B+', dobMonthDay: '10-08', cityIdx: 3 },
  { classNum: 5, sectionName: 'B', rollNumber: '504', fullName: 'Zoya Siddiqui', gender: 'Female', fatherName: 'Imran Siddiqui', motherName: 'Farah Siddiqui', bloodGroup: 'O+', dobMonthDay: '04-27', cityIdx: 2 },
  { classNum: 5, sectionName: 'C', rollNumber: '505', fullName: 'Yashwant Gokhale', gender: 'Male', fatherName: 'Milind Gokhale', motherName: 'Madhuri Gokhale', bloodGroup: 'A+', dobMonthDay: '07-31', cityIdx: 0 },

  // Class 6 (5 students)
  { classNum: 6, sectionName: 'A', rollNumber: '601', fullName: 'Kavya Rao', gender: 'Female', fatherName: 'Narayan Rao', motherName: 'Sudha Rao', bloodGroup: 'AB+', dobMonthDay: '01-14', cityIdx: 2 },
  { classNum: 6, sectionName: 'A', rollNumber: '602', fullName: 'Rohan Malhotra', gender: 'Male', fatherName: 'Vikram Malhotra', motherName: 'Shilpa Malhotra', bloodGroup: 'O+', dobMonthDay: '09-19', cityIdx: 3 },
  { classNum: 6, sectionName: 'B', rollNumber: '603', fullName: 'Meera Pillai', gender: 'Female', fatherName: 'Suresh Pillai', motherName: 'Geetha Pillai', bloodGroup: 'B+', dobMonthDay: '05-06', cityIdx: 1 },
  { classNum: 6, sectionName: 'B', rollNumber: '604', fullName: 'Pranav Tiwari', gender: 'Male', fatherName: 'Ashok Tiwari', motherName: 'Manju Tiwari', bloodGroup: 'A+', dobMonthDay: '11-24', cityIdx: 5 },
  { classNum: 6, sectionName: 'C', rollNumber: '605', fullName: 'Tanvi Bansal', gender: 'Female', fatherName: 'Vivek Bansal', motherName: 'Poonam Bansal', bloodGroup: 'O-', dobMonthDay: '03-08', cityIdx: 4 },

  // Class 7 (5 students)
  { classNum: 7, sectionName: 'A', rollNumber: '701', fullName: 'Siddharth Bose', gender: 'Male', fatherName: 'Debashis Bose', motherName: 'Soma Bose', bloodGroup: 'B+', dobMonthDay: '06-25', cityIdx: 7 },
  { classNum: 7, sectionName: 'A', rollNumber: '702', fullName: 'Nandini Agarwal', gender: 'Female', fatherName: 'Amit Agarwal', motherName: 'Swati Agarwal', bloodGroup: 'A+', dobMonthDay: '08-12', cityIdx: 3 },
  { classNum: 7, sectionName: 'B', rollNumber: '703', fullName: 'Aditya Patil', gender: 'Male', fatherName: 'Sandeep Patil', motherName: 'Rohini Patil', bloodGroup: 'O+', dobMonthDay: '12-20', cityIdx: 0 },
  { classNum: 7, sectionName: 'B', rollNumber: '704', fullName: 'Sneha Saxena', gender: 'Female', fatherName: 'Vivek Saxena', motherName: 'Kiran Saxena', bloodGroup: 'AB+', dobMonthDay: '04-02', cityIdx: 5 },
  { classNum: 7, sectionName: 'C', rollNumber: '705', fullName: 'Arjun Kapoor', gender: 'Male', fatherName: 'Rohan Kapoor', motherName: 'Anjali Kapoor', bloodGroup: 'B+', dobMonthDay: '10-15', cityIdx: 1 },

  // Class 8 (5 students)
  { classNum: 8, sectionName: 'A', rollNumber: '801', fullName: 'Shreya Subramanian', gender: 'Female', fatherName: 'Karthik Subramanian', motherName: 'Priya Subramanian', bloodGroup: 'A+', dobMonthDay: '02-04', cityIdx: 6 },
  { classNum: 8, sectionName: 'A', rollNumber: '802', fullName: 'Aryan Bhardwaj', gender: 'Male', fatherName: 'Manoj Bhardwaj', motherName: 'Rashmi Bhardwaj', bloodGroup: 'O+', dobMonthDay: '07-18', cityIdx: 5 },
  { classNum: 8, sectionName: 'B', rollNumber: '803', fullName: 'Niharika Sengupta', gender: 'Female', fatherName: 'Anirban Sengupta', motherName: 'Tania Sengupta', bloodGroup: 'B+', dobMonthDay: '11-29', cityIdx: 7 },
  { classNum: 8, sectionName: 'B', rollNumber: '804', fullName: 'Omkar Sawant', gender: 'Male', fatherName: 'Sachin Sawant', motherName: 'Ashwini Sawant', bloodGroup: 'O+', dobMonthDay: '05-14', cityIdx: 0 },
  { classNum: 8, sectionName: 'C', rollNumber: '805', fullName: 'Palak Mathur', gender: 'Female', fatherName: 'Nikhil Mathur', motherName: 'Shalini Mathur', bloodGroup: 'A-', dobMonthDay: '09-22', cityIdx: 3 },

  // Class 9 (5 students)
  { classNum: 9, sectionName: 'A', rollNumber: '901', fullName: 'Kushagra Srivastava', gender: 'Male', fatherName: 'Alok Srivastava', motherName: 'Neelam Srivastava', bloodGroup: 'B+', dobMonthDay: '01-27', cityIdx: 5 },
  { classNum: 9, sectionName: 'A', rollNumber: '902', fullName: 'Aishwarya Kamat', gender: 'Female', fatherName: 'Uday Kamat', motherName: 'Sujata Kamat', bloodGroup: 'O+', dobMonthDay: '06-03', cityIdx: 1 },
  { classNum: 9, sectionName: 'B', rollNumber: '903', fullName: 'Harshvardhan Singh', gender: 'Male', fatherName: 'Mahendra Singh', motherName: 'Kavita Singh', bloodGroup: 'AB+', dobMonthDay: '08-26', cityIdx: 3 },
  { classNum: 9, sectionName: 'B', rollNumber: '904', fullName: 'Ritika Das', gender: 'Female', fatherName: 'Tapan Das', motherName: 'Sharmila Das', bloodGroup: 'A+', dobMonthDay: '03-17', cityIdx: 7 },
  { classNum: 9, sectionName: 'C', rollNumber: '905', fullName: 'Tejas Venkataraman', gender: 'Male', fatherName: 'Suresh Venkataraman', motherName: 'Padma Venkataraman', bloodGroup: 'B-', dobMonthDay: '12-10', cityIdx: 6 },

  // Class 10 (5 students)
  { classNum: 10, sectionName: 'A', rollNumber: '1001', fullName: 'Aditi Thakur', gender: 'Female', fatherName: 'Sanjeev Thakur', motherName: 'Babita Thakur', bloodGroup: 'O+', dobMonthDay: '04-09', cityIdx: 0 },
  { classNum: 10, sectionName: 'A', rollNumber: '1002', fullName: 'Varun Nambiar', gender: 'Male', fatherName: 'Gopal Nambiar', motherName: 'Bindu Nambiar', bloodGroup: 'A+', dobMonthDay: '10-25', cityIdx: 1 },
  { classNum: 10, sectionName: 'B', rollNumber: '1003', fullName: 'Manya Ahuja', gender: 'Female', fatherName: 'Tarun Ahuja', motherName: 'Ruchi Ahuja', bloodGroup: 'B+', dobMonthDay: '02-19', cityIdx: 4 },
  { classNum: 10, sectionName: 'B', rollNumber: '1004', fullName: 'Rishabh Jain', gender: 'Male', fatherName: 'Kamal Jain', motherName: 'Mamta Jain', bloodGroup: 'AB+', dobMonthDay: '07-07', cityIdx: 3 },
  { classNum: 10, sectionName: 'C', rollNumber: '1005', fullName: 'Bhavya Shetty', gender: 'Female', fatherName: 'Naveen Shetty', motherName: 'Deepa Shetty', bloodGroup: 'O+', dobMonthDay: '11-11', cityIdx: 2 },
];

export const COMPLETE_50_STUDENTS_CATALOG: CompleteStudentSeed[] = RAW_STUDENTS_50.map(
  (entry, idx) => {
    const seq = idx + 1;
    const seq3 = String(seq).padStart(3, '0');
    const seq4 = String(seq).padStart(4, '0');
    const slug = entry.fullName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '');
    const birthYear = 2020 - (entry.classNum - 1);
    const admYear = Math.min(2026, 2027 - Math.ceil(entry.classNum / 2));
    const loc = CITY_LOCATIONS[entry.cityIdx % CITY_LOCATIONS.length];
    const street = loc.streets[idx % loc.streets.length];
    const houseNo = 10 + ((idx * 7) % 85);
    const pinSuffix = String(10 + (idx % 85)).padStart(2, '0');
    const num5 = String(10000 + seq).slice(0, 5);

    return {
      studentCode: `STU-2026-${seq3}`,
      admissionNumber: `ADM-2026-${seq4}`,
      className: `Class ${entry.classNum}`,
      sectionName: entry.sectionName,
      rollNumber: entry.rollNumber,
      fullName: entry.fullName,
      gender: entry.gender,
      dateOfBirth: `${birthYear}-${entry.dobMonthDay}`,
      admissionDate: `${admYear}-04-01`,
      bloodGroup: entry.bloodGroup,
      fatherName: entry.fatherName,
      motherName: entry.motherName,
      guardianName: entry.fatherName,
      // Clearly fictional reserved-range sample contact numbers; SMS paused until verified
      guardianContact: `+9190000${num5}`,
      alternateMobile: `+9190001${num5}`,
      whatsappNumber: `+9190002${num5}`,
      emergencyContact: `+9190003${num5}`,
      phone: `+9190004${num5}`,
      email: `${slug}.${seq3}@sample.school.invalid`,
      address: `${houseNo}, ${street}, Near Central Park`,
      city: loc.city,
      state: loc.state,
      pinCode: `${loc.pinPrefix}${pinSuffix}`,
      isActive: true,
      seedIndex: idx,
    };
  }
);

export async function seedSchoolRoster50(
  organizationId: number,
  actorUserId: number | null = null,
  actorUserName = 'System'
): Promise<{
  alreadySeeded: boolean;
  classesCreated: number;
  divisionsCreated: number;
  studentsInserted: number;
  studentsSkipped: number;
  photosBackfilled: number;
}> {
  const existingClasses = await db
    .select()
    .from(classes)
    .where(eq(classes.organizationId, organizationId));

  const classByName = new Map<string, typeof classes.$inferSelect>();
  for (const c of existingClasses) {
    classByName.set(c.name.trim().toLowerCase(), c);
  }

  let classesCreated = 0;
  let divisionsCreated = 0;

  // Ensure Class 1 through Class 10 exist with Sections A, B, and C
  for (let classNum = 1; classNum <= 10; classNum++) {
    const className = `Class ${classNum}`;
    const key = className.toLowerCase();
    let cls = classByName.get(key);
    if (!cls) {
      const description =
        classNum <= 5
          ? `Primary Section · Grade ${classNum}`
          : classNum <= 8
            ? `Middle School · Grade ${classNum}`
            : `Secondary Board Batch · Grade ${classNum}`;
      [cls] = await db
        .insert(classes)
        .values({
          organizationId,
          name: className,
          academicYear: '2026-2027',
          capacity: 120,
          description,
          isDemo: true,
        })
        .returning();
      classByName.set(key, cls);
      classesCreated++;
    }

    const existingDivs = await db
      .select()
      .from(divisions)
      .where(and(eq(divisions.organizationId, organizationId), eq(divisions.classId, cls.id)));
    const divByName = new Map(existingDivs.map((d) => [d.name.trim().toUpperCase(), d]));

    for (const secName of ['A', 'B', 'C'] as const) {
      if (!divByName.has(secName)) {
        await db
          .insert(divisions)
          .values({
            organizationId,
            classId: cls.id,
            name: secName,
            capacity: 40,
          })
          .onConflictDoNothing();
        divisionsCreated++;
      }
    }
  }

  // Load all divisions after creation
  const allDivisions = await db
    .select()
    .from(divisions)
    .where(eq(divisions.organizationId, organizationId));

  const divLookup = new Map<string, number>();
  for (const d of allDivisions) {
    divLookup.set(`${d.classId}:${d.name.trim().toUpperCase()}`, d.id);
  }

  // Ensure baseline subjects and faculty exist if the school has none yet
  const subjectNames = ['Mathematics', 'Science', 'English Literature', 'Social Studies', 'Computer Science'];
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

  const existingTeachers = await db
    .select()
    .from(teachers)
    .where(eq(teachers.organizationId, organizationId));

  if (existingTeachers.length === 0) {
    const class10 = classByName.get('class 10');
    const class9 = classByName.get('class 9');
    const [teacher1] = await db
      .insert(teachers)
      .values({
        organizationId,
        teacherCode: 'TCH-2026-01',
        fullName: 'Dr. Meera Deshmukh',
        email: 'meera.deshmukh@faculty.school.invalid',
        phone: '+919000511201',
        subjectsList: ['Mathematics', 'Science'],
        isDemo: true,
      })
      .returning();

    const [teacher2] = await db
      .insert(teachers)
      .values({
        organizationId,
        teacherCode: 'TCH-2026-02',
        fullName: 'Prof. Arjun Krishnan',
        email: 'arjun.krishnan@faculty.school.invalid',
        phone: '+919000511202',
        subjectsList: ['Computer Science', 'English Literature'],
        isDemo: true,
      })
      .returning();

    if (class10 && class9) {
      const div10A = divLookup.get(`${class10.id}:A`);
      const div10B = divLookup.get(`${class10.id}:B`);
      const div9A = divLookup.get(`${class9.id}:A`);
      const assignmentRows = [];
      if (div10A) {
        assignmentRows.push({
          organizationId,
          teacherId: teacher1.id,
          classId: class10.id,
          divisionId: div10A,
          subjectName: 'Mathematics',
          isClassTeacher: true,
        });
      }
      if (div10B) {
        assignmentRows.push({
          organizationId,
          teacherId: teacher2.id,
          classId: class10.id,
          divisionId: div10B,
          subjectName: 'Computer Science',
          isClassTeacher: true,
        });
      }
      if (div9A) {
        assignmentRows.push({
          organizationId,
          teacherId: teacher1.id,
          classId: class9.id,
          divisionId: div9A,
          subjectName: 'Science',
          isClassTeacher: false,
        });
      }
      if (assignmentRows.length > 0) {
        await db.insert(teacherAssignments).values(assignmentRows);
      }

      if (div10A) {
        const existingSchedules = await db
          .select({ id: classSchedules.id })
          .from(classSchedules)
          .where(eq(classSchedules.organizationId, organizationId))
          .limit(1);
        if (existingSchedules.length === 0) {
          const todayWd = new Date().getDay();
          const weekdaysToSeed = Array.from(new Set([1, 2, 3, 4, 5, todayWd === 0 ? 1 : todayWd]));
          for (const wd of weekdaysToSeed) {
            await db.insert(classSchedules).values([
              {
                organizationId,
                classId: class10.id,
                divisionId: div10A,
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
                divisionId: div10A,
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
        }
      }
    }
  }

  // Fetch existing students, photos, and QR passes for idempotent insertion
  const existingStudents = await db
    .select()
    .from(students)
    .where(eq(students.organizationId, organizationId));

  const existingPhotos = await db
    .select({ studentId: studentPhotos.studentId })
    .from(studentPhotos)
    .where(eq(studentPhotos.organizationId, organizationId));
  const photoStudentIds = new Set(existingPhotos.map((p) => p.studentId));

  const existingPasses = await db
    .select({ studentId: studentQrPasses.studentId })
    .from(studentQrPasses)
    .where(eq(studentQrPasses.organizationId, organizationId));
  const passStudentIds = new Set(existingPasses.map((p) => p.studentId));

  const existingCodeMap = new Map(existingStudents.map((s) => [s.studentCode, s]));
  const existingAdmSet = new Set(
    existingStudents.map((s) => (s.admissionNumber || '').trim()).filter(Boolean)
  );
  const existingRollKeys = new Set(
    existingStudents.map((s) => `${s.classId}:${s.divisionId}:${s.rollNumber}`)
  );

  let studentsInserted = 0;
  let studentsSkipped = 0;
  let photosBackfilled = 0;

  for (const s of COMPLETE_50_STUDENTS_CATALOG) {
    const cls = classByName.get(s.className.toLowerCase());
    if (!cls) {
      studentsSkipped++;
      continue;
    }
    const divisionId = divLookup.get(`${cls.id}:${s.sectionName}`);
    if (!divisionId) {
      studentsSkipped++;
      continue;
    }

    const rollKey = `${cls.id}:${divisionId}:${s.rollNumber}`;
    const existingByCode = existingCodeMap.get(s.studentCode);

    if (existingByCode || existingAdmSet.has(s.admissionNumber) || existingRollKeys.has(rollKey)) {
      // Safely ensure photo & QR pass exist for existing seeded record without duplicating student
      if (existingByCode) {
        if (!photoStudentIds.has(existingByCode.id)) {
          await db.insert(studentPhotos).values({
            organizationId,
            studentId: existingByCode.id,
            mimeType: 'image/svg+xml',
            imageData: buildStudentPortraitDataUri({ seedIndex: s.seedIndex, gender: s.gender }),
            consentGiven: true,
            consentBy: s.guardianName,
            retentionDays: 365,
            capturedByUserId: actorUserId,
          });
          photoStudentIds.add(existingByCode.id);
          photosBackfilled++;
        }
        if (!passStudentIds.has(existingByCode.id)) {
          const qr = generateOpaqueQrToken();
          await db.insert(studentQrPasses).values({
            organizationId,
            studentId: existingByCode.id,
            tokenHash: qr.tokenHash,
            tokenValue: qr.tokenValue,
            status: 'active',
          });
          passStudentIds.add(existingByCode.id);
        }
      }
      studentsSkipped++;
      continue;
    }

    const [createdStudent] = await db
      .insert(students)
      .values({
        organizationId,
        studentCode: s.studentCode,
        fullName: s.fullName,
        rollNumber: s.rollNumber,
        classId: cls.id,
        divisionId,
        email: s.email,
        phone: s.phone,
        fatherName: s.fatherName,
        motherName: s.motherName,
        guardianName: s.guardianName,
        guardianContact: s.guardianContact,
        alternateMobile: s.alternateMobile,
        whatsappNumber: s.whatsappNumber,
        emergencyContact: s.emergencyContact,
        gender: s.gender,
        bloodGroup: s.bloodGroup,
        admissionDate: s.admissionDate,
        address: s.address,
        city: s.city,
        state: s.state,
        pinCode: s.pinCode,
        dateOfBirth: s.dateOfBirth,
        admissionNumber: s.admissionNumber,
        notes: '',
        photoConsent: true,
        photoConsentAt: new Date(),
        isSampleRecord: true,
        contactVerified: false,
        isDemo: true,
        isActive: s.isActive,
      })
      .returning();

    await db.insert(studentPhotos).values({
      organizationId,
      studentId: createdStudent.id,
      mimeType: 'image/svg+xml',
      imageData: buildStudentPortraitDataUri({ seedIndex: s.seedIndex, gender: s.gender }),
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

    existingCodeMap.set(s.studentCode, createdStudent);
    existingAdmSet.add(s.admissionNumber);
    existingRollKeys.add(rollKey);
    photoStudentIds.add(createdStudent.id);
    passStudentIds.add(createdStudent.id);
    studentsInserted++;
  }

  if (studentsInserted > 0 || classesCreated > 0) {
    await logActivity({
      organizationId,
      userId: actorUserId,
      userName: actorUserName,
      action: 'School student roster seeded',
      entityType: 'organization',
      entityId: organizationId,
      referenceText: `${studentsInserted} students across Class 1–10 (Sections A, B, C)`,
      result: 'Success',
    });
  }

  return {
    alreadySeeded: studentsInserted === 0 && classesCreated === 0,
    classesCreated,
    divisionsCreated,
    studentsInserted,
    studentsSkipped,
    photosBackfilled,
  };
}

// Backwards-compatible wrapper used by authRoutes and systemRoutes
export async function seedDemoDataset(organizationId: number, userId: number, userName: string) {
  return seedSchoolRoster50(organizationId, userId, userName);
}

export async function backfillMissingDemoStudents(
  organizationId: number,
  actorUserId: number | null = null
) {
  const res = await seedSchoolRoster50(organizationId, actorUserId, 'System');
  return {
    insertedCount: res.studentsInserted,
    skippedCount: res.studentsSkipped,
  };
}
