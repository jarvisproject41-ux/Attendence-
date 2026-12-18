export type UserRole = 'admin' | 'teacher' | 'student';

export type NavTab =
  | 'dashboard'
  | 'attendance'
  | 'continue_scanning'
  | 'classes'
  | 'schedule'
  | 'students'
  | 'teachers'
  | 'admins'
  | 'messages'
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
  isSuperAdmin?: boolean;
  requiresLoginCode?: boolean;
  organizationId: number;
  teacherId: number | null;
  studentId: number | null;
  teacherPermissions?: TeacherPermissions | null;
}

export interface AdminAccountItem {
  id: number;
  fullName: string;
  email: string;
  role: 'admin';
  isSuperAdmin: boolean;
  isPermanent: boolean;
  isActive: boolean;
  requiresLoginCode: boolean;
  createdByUserId: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedAdminCredentials {
  adminName: string;
  loginId: string;
  password: string | null;
  loginCode: string | null;
  mode: 'created' | 'reset';
}

export interface OrganizationSettings {
  allowStudentHistory: boolean;
  requirePhotoConsent: boolean;
  photoRetentionDays: number;
  allowManualCheckInByTeacher: boolean;
  qrPassExpiryDays: number;
  defaultCheckInCutoff: string;
  registrationLocked?: boolean;
  registrationLockedAt?: string;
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

export type StudentAccountStatus = 'active' | 'deactivated' | 'none';

export interface GeneratedStudentCredentials {
  studentId: number;
  studentName: string;
  loginId: string;
  password: string;
  mode: 'created' | 'reset';
}

export interface StudentItem {
  id: number;
  studentCode: string;
  userId?: number | null;
  accountStatus?: StudentAccountStatus;
  loginEmail?: string;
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

export type SmsGatewayProvider =
  | 'android_sim'
  | 'msg91'
  | 'fast2sms'
  | 'twilio'
  | 'custom_dlt_webhook';
export type SmsNotificationProvider = SmsGatewayProvider;
export type AndroidGatewayConnectionMode = 'agent_polling' | 'http_push';
export type SmsRecipientType = 'parent' | 'admin';
export type SmsEventType = 'check_in' | 'check_out' | 'test';
export type SmsDeliveryStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'failed';

export interface AndroidGatewayLiveStatus {
  mode: AndroidGatewayConnectionMode;
  state: 'online' | 'waiting' | 'offline' | 'unpaired' | 'ready';
  label: string;
  detail: string;
  online: boolean;
  tokenConfigured: boolean;
  endpointConfigured: boolean;
  deviceName: string;
  lastSeenAt: string | null;
  battery: number | null;
  lastError: string;
}

export interface SmsSettings {
  id: number;
  organizationId: number;
  enabled: boolean;
  gatewayProvider: SmsGatewayProvider;
  senderId: string;
  countryCode: string;
  adminMobileNumber: string;
  parentNotificationsEnabled: boolean;
  adminNotificationsEnabled: boolean;
  androidGatewayConnectionMode: AndroidGatewayConnectionMode;
  androidGatewayEndpointUrl: string;
  androidGatewayTokenConfigured: boolean;
  androidGatewayStatus: AndroidGatewayLiveStatus;
  dltEntityId: string;
  dltCheckInTemplateId: string;
  dltCheckOutTemplateId: string;
  checkInMessageTemplate: string;
  checkOutMessageTemplate: string;
  updatedAt: string;
}

export interface SmsProviderEnvStatus {
  android_sim: boolean;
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
  sending: number;
}

export interface SmsNotificationItem {
  id: number;
  studentId: number;
  studentName: string;
  rollNumber: string;
  attendanceRecordId: number;
  attendanceDate: string;
  eventType: SmsEventType;
  recipientType: SmsRecipientType;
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
  gatewayOnline?: boolean;
  adminNotified?: boolean;
  adminStatus?: SmsDeliveryStatus;
  adminPhone?: string;
}

export type TeacherAccountStatus = 'active' | 'deactivated' | 'none';

export interface GeneratedTeacherCredentials {
  teacherId: number;
  teacherName: string;
  loginId: string;
  password: string;
  mode: 'created' | 'reset';
}

export interface TeacherItem {
  id: number;
  teacherCode: string;
  userId?: number | null;
  accountStatus?: TeacherAccountStatus;
  loginEmail?: string;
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

export interface FirebaseStatusReport {
  configured: boolean;
  projectId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  hydrated: boolean;
  migratedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  pendingChanges: number;
  pendingPhotos: number;
  uploadedPhotos: number;
  syncedDocsCount: number;
  storageBucketStatus: 'enabled' | 'not_enabled' | 'unknown';
  hasActiveFirebaseSession: boolean;
  firebaseEmail: string | null;
  localRowTotal: number;
  localCounts: Record<string, number>;
  quotaExceeded: boolean;
}

export interface FirebaseSyncSummary {
  synced: number;
  skipped: number;
  deleted: number;
  failed: number;
  photosUploaded: number;
  photosPending: number;
  quotaExceeded: boolean;
  storageBucketStatus: 'enabled' | 'not_enabled' | 'unknown';
  error?: string;
}

export interface BrandingSettings {
  websiteName: string;
  instituteName: string;
  shortName: string;
  browserTabTitle: string;
  logoUrl: string;
  faviconUrl: string;
  hasLogo: boolean;
  hasFavicon: boolean;
  primaryColor: string;
  secondaryColor: string;
  updatedAt: string | null;
}

export interface MessageRecipientOption {
  id: number;
  studentCode: string;
  admissionNumber: string;
  fullName: string;
  rollNumber: string;
  classId: number;
  className: string;
  divisionId: number;
  divisionName: string;
  hasPhoto: boolean;
  photoPreview: string | null;
}

export interface MessageClassOption {
  id: number;
  name: string;
  divisions: Array<{ id: number; name: string }>;
}

export interface MessageStaffOption {
  userId: number;
  fullName: string;
  role: 'admin' | 'teacher';
  email: string;
}

export interface MessageConversation {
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
  studentPhotoPreview: string | null;
  lastMessagePreview: string;
  lastMessageAt: string;
  lastSenderRole: 'admin' | 'teacher' | 'student' | '';
  unreadCount: number;
  unreadForStaff: number;
  unreadForStudent: number;
  isOwnConversation: boolean;
  messageCount?: number;
}

export interface InternalMessage {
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
  bulkTargetLabel?: string | null;
  readAt: string | null;
  createdAt: string;
  isMine: boolean;
}

export interface BulkMessageGroup {
  id: number;
  groupUid: string;
  senderUserId: number;
  senderName: string;
  senderRole: 'admin' | 'teacher';
  scopeType: 'class' | 'all_students';
  classId: number | null;
  divisionId: number | null;
  targetLabel: string;
  content: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  status: 'pending' | 'sending' | 'completed' | 'partial' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export interface BulkPreviewResult {
  scopeType: 'class' | 'all_students';
  targetLabel: string;
  totalRecipients: number;
  sampleStudents: Array<{ id: number; fullName: string; rollNumber: string; className: string; divisionName: string }>;
}

