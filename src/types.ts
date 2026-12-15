export type UserRole = 'admin' | 'teacher' | 'student';

export type NavTab =
  | 'dashboard'
  | 'attendance'
  | 'classes'
  | 'schedule'
  | 'students'
  | 'teachers'
  | 'reports'
  | 'sheets'
  | 'logs'
  | 'notifications'
  | 'settings'
  | 'profile';

export interface TeacherPermissions {
  canMarkAttendance: boolean;
  canScanQr: boolean;
  canManualVerify: boolean;
}

export interface AuthUser {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  organizationId: number;
  teacherId: number | null;
  studentId: number | null;
  teacherPermissions?: TeacherPermissions | null;
}

export interface OrganizationSettings {
  allowStudentHistory: boolean;
  requirePhotoConsent: boolean;
  photoRetentionDays: number;
  allowManualCheckInByTeacher: boolean;
  qrPassExpiryDays: number;
  defaultCheckInCutoff: string;
}

export interface OrganizationInfo {
  id: number;
  name: string;
  academicYear: string;
  settings: OrganizationSettings;
}

export interface DivisionItem {
  id: number;
  classId: number;
  name: string;
  capacity: number;
  studentCount?: number;
  presentCount?: number;
}

export interface ClassItem {
  id: number;
  name: string;
  academicYear: string;
  capacity: number;
  description: string;
  isDemo: boolean;
  divisions: DivisionItem[];
  totalStudents: number;
  presentToday: number;
  absentToday: number;
  teachers: Array<{
    id: number;
    teacherId: number;
    teacherName: string;
    divisionId: number | null;
    subjectName: string;
    isClassTeacher: boolean;
  }>;
}

export interface ScheduleItem {
  id: number;
  classId: number;
  className: string;
  divisionId: number;
  divisionName: string;
  subjectName: string;
  teacherId: number;
  teacherName: string;
  weekday: number;
  startTime: string;
  endTime: string;
  roomNumber: string;
  isDemo: boolean;
}

export interface StudentItem {
  id: number;
  studentCode: string;
  fullName: string;
  rollNumber: string;
  classId: number;
  className: string;
  divisionId: number;
  divisionName: string;
  email: string;
  phone: string;
  fatherName: string;
  motherName: string;
  guardianName: string;
  guardianContact: string;
  alternateMobile: string;
  whatsappNumber: string;
  emergencyContact: string;
  gender: string;
  bloodGroup: string;
  admissionDate: string;
  address: string;
  city: string;
  state: string;
  pinCode: string;
  dateOfBirth: string;
  admissionNumber: string;
  notes: string;
  photoConsent: boolean;
  isActive: boolean;
  isSampleRecord: boolean;
  contactVerified: boolean;
  isDemo: boolean;
  hasPhoto: boolean;
  photoPreview: string | null;
  qrPassStatus: string;
}

export interface AttendanceRow {
  studentId: number;
  studentCode: string;
  admissionNumber?: string;
  fullName: string;
  rollNumber: string;
  divisionName: string;
  contactVerified?: boolean;
  isDemo: boolean;
  hasPhoto: boolean;
  photoPreview: string | null;
  qrToken: string | null;
  status: 'present' | 'absent' | 'not_checked_in';
  checkInTime: string | null;
  checkOutTime: string | null;
  checkOutMethod?: string;
  verificationMethod: string;
  verificationStatus: string;
  notes: string;
}

export type SmsGatewayProvider = 'msg91' | 'fast2sms' | 'twilio' | 'custom_dlt_webhook';
export type SmsNotificationProvider = SmsGatewayProvider;
export type SmsEventType = 'check_in' | 'check_out';
export type SmsDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'failed';

export interface SmsSettings {
  id: number;
  organizationId: number;
  enabled: boolean;
  gatewayProvider: SmsGatewayProvider;
  senderId: string;
  countryCode: string;
  dltEntityId: string;
  dltCheckInTemplateId: string;
  dltCheckOutTemplateId: string;
  checkInMessageTemplate: string;
  checkOutMessageTemplate: string;
  updatedAt: string;
}

export interface SmsProviderEnvStatus {
  msg91: boolean;
  fast2sms: boolean;
  twilio: boolean;
  custom_dlt_webhook: boolean;
}

export interface SmsNotificationsSummary {
  total: number;
  checkInCount: number;
  checkOutCount: number;
  sent: number;
  delivered: number;
  failed: number;
  pending: number;
}

export interface SmsNotificationItem {
  id: number;
  studentId: number;
  studentName: string;
  rollNumber: string;
  attendanceRecordId: number;
  attendanceDate: string;
  eventType: SmsEventType;
  recipientPhone: string;
  senderIdentity: string;
  messageBody: string;
  gatewayProvider: SmsNotificationProvider;
  dltTemplateId: string;
  status: SmsDeliveryStatus;
  providerMessageId: string;
  errorMessage: string;
  attemptCount: number;
  eventTimestamp: string;
  sentAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface SmsDispatchOutcome {
  triggered: boolean;
  duplicatePrevented?: boolean;
  disabled?: boolean;
  unverifiedSampleContact?: boolean;
  status?: SmsDeliveryStatus;
  recipientPhone?: string;
  senderIdentity?: string;
  messageBody?: string;
  errorMessage?: string;
  gatewayProvider?: string;
}

export interface TeacherItem {
  id: number;
  teacherCode: string;
  fullName: string;
  email: string;
  phone: string;
  subjectsList: string[];
  canMarkAttendance: boolean;
  canScanQr: boolean;
  canManualVerify: boolean;
  isActive: boolean;
  isDemo: boolean;
  assignments: Array<{
    id: number;
    classId: number;
    className: string;
    divisionId: number | null;
    divisionName: string | null;
    subjectName: string;
    isClassTeacher: boolean;
  }>;
}

export interface ActivityLogItem {
  id: number;
  userName: string;
  action: string;
  entityType: string;
  referenceText: string;
  verificationMethod: string;
  result: string;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}
