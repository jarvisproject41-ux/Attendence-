import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, Check, Clock, MessageSquare, QrCode, User, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { BrandMark, displayInstituteName, useBranding } from '../lib/branding.tsx';
import type { AuthUser, ClassItem, OrganizationInfo } from '../types.ts';
import { QrPassModal } from './QrPassModal.tsx';

interface StudentPortalViewProps {
  user: AuthUser;
  classes: ClassItem[];
  organization: OrganizationInfo | null;
  unreadMessages?: number;
  onOpenMessages?: () => void;
}

interface StudentProfileSummary {
  id: number;
  fullName: string;
  rollNumber: string;
  studentCode: string;
  email?: string;
  classId: number;
  className: string;
  divisionId: number;
  divisionName: string;
}

interface StudentAttendanceEntry {
  id: number;
  attendanceDate: string;
  status: 'present' | 'absent' | 'not_checked_in';
  checkInTime: string | null;
  checkOutTime?: string | null;
  verificationMethod: string;
  verificationStatus: string;
}

export const StudentPortalView: React.FC<StudentPortalViewProps> = ({
  user,
  classes,
  organization,
  unreadMessages = 0,
  onOpenMessages,
}) => {
  const { branding } = useBranding();
  const [student, setStudent] = useState<StudentProfileSummary | null>(null);
  const [records, setRecords] = useState<StudentAttendanceEntry[]>([]);
  const [qrPass, setQrPass] = useState<{ tokenValue: string; status: string } | null>(null);
  const [photoSrc, setPhotoSrc] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const allowHistory = organization?.settings?.allowStudentHistory ?? true;

  const loadStudentData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        student: StudentProfileSummary | null;
        records: StudentAttendanceEntry[];
      }>('/api/attendance');
      setStudent(res.student);
      setRecords(res.records || []);

      if (res.student) {
        const [qrResult, photoResult] = await Promise.allSettled([
          apiRequest<{ qrPass: { tokenValue: string; status: string } | null }>(
            `/api/students/${res.student.id}/qr-pass`
          ),
          apiRequest<{ imageData: string }>(`/api/students/${res.student.id}/photo`),
        ]);
        setQrPass(qrResult.status === 'fulfilled' ? qrResult.value.qrPass : null);
        setPhotoSrc(photoResult.status === 'fulfilled' ? photoResult.value.imageData : null);
      } else {
        setQrPass(null);
        setPhotoSrc(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load student portal');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStudentData();
  }, [loadStudentData]);

  const presentCount = records.filter((r) => r.status === 'present').length;
  const absentCount = records.filter((r) => r.status === 'absent').length;
  const assignedClass = classes.find((c) => c.id === student?.classId);

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto py-12 text-center text-xs text-[#64748B]">
        Loading student record...
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <BrandMark size="lg" />
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5B8DEF] truncate">
              {displayInstituteName(organization?.name, branding)}
            </p>
            <h1 className="font-display text-lg sm:text-xl font-bold text-[#263247] leading-tight">
              Student Attendance Portal
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Personal QR pass, assigned class details, and attendance history.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          {onOpenMessages && (
            <button
              type="button"
              onClick={onOpenMessages}
              className="h-9.5 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5 text-[#5B8DEF]" />
              <span>My Messages</span>
              {unreadMessages > 0 && (
                <span className="font-mono text-[10.5px] px-1.5 py-0.2 rounded-md bg-[#5B8DEF] text-white font-bold tabular-nums">
                  {unreadMessages}
                </span>
              )}
            </button>
          )}
          {student && qrPass && (
            <button
              type="button"
              onClick={() => setShowQr(true)}
              className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>View My QR Pass</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700">
          {error}
        </div>
      )}

      {!student ? (
        <div className="dp-card p-6">
          <h2 className="font-display text-sm font-bold text-[#263247]">
            Student Record Not Linked Yet
          </h2>
          <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">
            Your account (<span className="font-mono">{user.email}</span>) is signed in as a
            Student, but no enrolled student profile matches this email yet. Ask your school
            Administrator to add or update your student record with this email address.
          </p>
        </div>
      ) : (
        <>
          <div className="dp-card p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-14 h-14 rounded-2xl border border-[#DCE5F5] bg-[#EEF3FE] overflow-hidden flex items-center justify-center shrink-0">
                  {photoSrc ? (
                    <img
                      src={photoSrc}
                      alt={student.fullName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <User className="w-6 h-6 text-[#5B8DEF]" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="font-display text-base font-bold text-[#263247] truncate">
                    {student.fullName}
                  </div>
                  <div className="text-xs text-[#64748B] mt-0.5 font-mono">
                    Roll {student.rollNumber} · ID {student.studentCode}
                  </div>
                  <div className="text-xs text-[#64748B] mt-0.5 truncate">
                    {student.email || user.email}
                  </div>
                  <div className="text-xs text-[#263247] mt-1.5">
                    Class: <strong className="font-semibold">{student.className}</strong> · Division{' '}
                    <strong className="font-semibold">{student.divisionName}</strong>
                  </div>
                  {assignedClass && assignedClass.teachers.length > 0 && (
                    <div className="text-xs text-[#64748B] mt-1">
                      Teachers:{' '}
                      {assignedClass.teachers
                        .map((t) => `${t.teacherName}${t.subjectName ? ` (${t.subjectName})` : ''}`)
                        .join(', ')}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-6 text-xs border-t sm:border-t-0 pt-3 sm:pt-0 border-[#EDF2FC]">
                <div>
                  <div className="text-[#64748B]">Present</div>
                  <div className="font-mono text-lg font-bold text-[#379E85] tabular-nums">
                    {presentCount}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Absent</div>
                  <div className="font-mono text-lg font-bold text-[#D64B4B] tabular-nums">
                    {absentCount}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="dp-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EDF2FC] flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-[#263247]">
                <CalendarDays className="w-4 h-4 text-[#A78BFA]" />
                <span>Attendance History</span>
              </div>
              <span className="text-[11px] font-mono text-[#64748B]">
                {allowHistory ? `${records.length} entries` : 'Disabled by admin'}
              </span>
            </div>

            {!allowHistory ? (
              <div className="p-6 text-center text-xs text-[#64748B]">
                Personal attendance history viewing is currently disabled by your school
                Administrator.
              </div>
            ) : records.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#64748B]">
                No attendance records recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-[#F1F5FF]">
                {records.map((rec) => (
                  <div key={rec.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                          rec.status === 'present'
                            ? 'bg-[#55BFA5] text-white'
                            : rec.status === 'absent'
                              ? 'border-2 border-[#EF6B6B]/60 bg-[#EF6B6B]/12 text-[#D64B4B]'
                              : 'border border-[#DCE5F5] text-[#94A3B8]'
                        }`}
                      >
                        {rec.status === 'present' ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : rec.status === 'absent' ? (
                          <X className="w-3.5 h-3.5" />
                        ) : (
                          <Clock className="w-3 h-3" />
                        )}
                      </span>
                      <div>
                        <div className="text-sm font-semibold text-[#263247] font-mono">
                          {rec.attendanceDate}
                        </div>
                        <div className="text-[11px] text-[#64748B] capitalize">
                          Method: {rec.verificationMethod.replace('_', ' ')}
                        </div>
                      </div>
                    </div>

                    <div className="text-right">
                      <div
                        className={`text-xs font-semibold capitalize ${
                          rec.status === 'present'
                            ? 'text-[#379E85]'
                            : rec.status === 'absent'
                              ? 'text-[#D64B4B]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {rec.status.replace('_', ' ')}
                      </div>
                      <div className="text-[11px] font-mono text-[#94A3B8] tabular-nums">
                        {rec.checkInTime
                          ? `In ${new Date(rec.checkInTime).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : '—'}
                        {rec.checkOutTime
                          ? ` · Out ${new Date(rec.checkOutTime).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {showQr && student && qrPass && (
        <QrPassModal
          title={student.fullName}
          subtitle={`${student.className} · Division ${student.divisionName} · Roll ${student.rollNumber}`}
          tokenValue={qrPass.tokenValue}
          status={qrPass.status}
          studentId={student.id}
          canManage={false}
          onClose={() => setShowQr(false)}
        />
      )}
    </div>
  );
};
