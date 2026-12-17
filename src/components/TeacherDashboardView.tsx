import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  FolderKanban,
  GraduationCap,
  MessageSquare,
  QrCode,
  ScanLine,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { BrandMark, useBranding } from '../lib/branding.tsx';
import type { ActivityLogItem, AuthUser, TeacherItem } from '../types.ts';

interface TeacherDashboardData {
  teacher: TeacherItem;
  todayDate: string;
  todayWeekday: number;
  summary: {
    assignedClassCount: number;
    assignedDivisionCount: number;
    totalAssignedStudents: number;
    presentToday: number;
    absentToday: number;
    notCheckedInToday: number;
    attendancePercentage: number;
    photoVerifiedToday: number;
    manualIdToday: number;
  };
  assignedClasses: Array<{
    classId: number;
    className: string;
    divisionId: number;
    divisionName: string;
    subjectName: string;
    isClassTeacher: boolean;
    studentCount: number;
    presentToday: number;
    absentToday: number;
  }>;
  todaysClasses: Array<{
    id: number;
    classId: number;
    className: string;
    divisionId: number;
    divisionName: string;
    subjectName: string;
    weekday: number;
    startTime: string;
    endTime: string;
    roomNumber: string;
  }>;
  weeklyTimetable: Array<{
    id: number;
    classId: number;
    className: string;
    divisionId: number;
    divisionName: string;
    subjectName: string;
    weekday: number;
    startTime: string;
    endTime: string;
    roomNumber: string;
  }>;
  recentActivity: ActivityLogItem[];
}

interface TeacherDashboardViewProps {
  user: AuthUser;
  unreadMessages?: number;
  onOpenMessages?: () => void;
  onOpenAttendance: (classId: number, divisionId: number, autoOpenScanner?: boolean) => void;
  onOpenSchedule: () => void;
  onOpenReports: () => void;
}

const WEEKDAYS = [
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' },
];

export const TeacherDashboardView: React.FC<TeacherDashboardViewProps> = ({
  user,
  unreadMessages = 0,
  onOpenMessages,
  onOpenAttendance,
  onOpenSchedule,
  onOpenReports,
}) => {
  const { branding } = useBranding();
  const [data, setData] = useState<TeacherDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<TeacherDashboardData>('/api/teachers/me/dashboard');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load teacher dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  if (loading && !data) {
    return (
      <div className="max-w-6xl mx-auto py-16 text-center text-xs text-[#64748B]">
        Loading your classroom dashboard...
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-4xl mx-auto p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const firstAssigned = data.assignedClasses[0] || null;
  const canScan = data.teacher.canScanQr;
  const canVerify = data.teacher.canManualVerify;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Welcome Banner */}
      <div className="dp-card p-5 sm:p-6 bg-gradient-to-r from-white via-white to-[#5B8DEF]/8">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <BrandMark size="lg" className="mt-0.5" />
            <div className="space-y-1.5 min-w-0">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-[#5B8DEF] max-w-full">
                <UserCheck className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {branding.instituteName} · Teacher Workspace · {data.teacher.teacherCode}
                </span>
              </div>
              <h1 className="font-display text-2xl font-bold text-[#263247] tracking-tight">
                Welcome back, {data.teacher.fullName || user.fullName}
              </h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748B]">
                <span>
                  {new Date().toLocaleDateString('en-US', {
                    weekday: 'long',
                    month: 'long',
                    day: 'numeric',
                  })}
                </span>
                {data.teacher.subjectsList.length > 0 && (
                  <>
                    <span>·</span>
                    <span>Subjects: {data.teacher.subjectsList.join(', ')}</span>
                  </>
                )}
                <span>·</span>
                <span className="inline-flex items-center gap-1 text-[#263247]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#55BFA5]" />
                  {[
                    data.teacher.canMarkAttendance && 'Manual Register',
                    data.teacher.canScanQr && 'QR Scan',
                    data.teacher.canManualVerify && 'Photo/ID Verify',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'View-only'}
                </span>
              </div>
            </div>
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!firstAssigned || !canScan}
              onClick={() =>
                firstAssigned &&
                onOpenAttendance(firstAssigned.classId, firstAssigned.divisionId, true)
              }
              title={
                !firstAssigned
                  ? 'Assign a class first to scan passes'
                  : !canScan
                    ? 'QR scanning permission disabled'
                    : 'Launch QR Pass Scanner'
              }
              className="h-10 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-all disabled:opacity-45"
            >
              <QrCode className="w-4 h-4" />
              <span>Quick QR Scanner</span>
            </button>

            <button
              type="button"
              disabled={!firstAssigned || !canScan || !canVerify}
              onClick={() =>
                firstAssigned &&
                onOpenAttendance(firstAssigned.classId, firstAssigned.divisionId, true)
              }
              title={
                !firstAssigned
                  ? 'No assigned class yet'
                  : !canVerify
                    ? 'Photo verification permission disabled'
                    : 'Open Photo Verification flow'
              }
              className="h-10 px-4 rounded-xl bg-[#55BFA5] hover:bg-[#44AD93] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-all disabled:opacity-45"
            >
              <Camera className="w-4 h-4" />
              <span>Photo Verification</span>
            </button>

            {onOpenMessages && (
              <button
                type="button"
                onClick={onOpenMessages}
                className="h-10 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Messages</span>
                {unreadMessages > 0 && (
                  <span className="font-mono text-[10.5px] px-1.5 py-0.2 rounded-md bg-[#5B8DEF] text-white font-bold tabular-nums">
                    {unreadMessages}
                  </span>
                )}
              </button>
            )}

            {firstAssigned && (
              <button
                type="button"
                onClick={() =>
                  onOpenAttendance(firstAssigned.classId, firstAssigned.divisionId, false)
                }
                className="h-10 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <ScanLine className="w-3.5 h-3.5 text-[#A78BFA]" />
                <span>Open Register</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Today's Attendance Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="dp-card p-4 transition-transform duration-150 hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#64748B]">Assigned Students</span>
            <div className="w-8 h-8 rounded-xl bg-[#5B8DEF]/12 text-[#5B8DEF] flex items-center justify-center">
              <GraduationCap className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[#263247] tabular-nums">
            {data.summary.totalAssignedStudents}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Across {data.summary.assignedClassCount} class(es), {data.summary.assignedDivisionCount}{' '}
            division(s)
          </div>
        </div>

        <div className="dp-card p-4 transition-transform duration-150 hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#64748B]">Present Today</span>
            <div className="w-8 h-8 rounded-xl bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[#379E85] tabular-nums">
            {data.summary.presentToday}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            {data.summary.attendancePercentage}% checked in · {data.summary.photoVerifiedToday} photo
            verified
          </div>
        </div>

        <div className="dp-card p-4 transition-transform duration-150 hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#64748B]">Absent Today</span>
            <div className="w-8 h-8 rounded-xl bg-[#EF6B6B]/14 text-[#D64B4B] flex items-center justify-center">
              <XCircle className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[#D64B4B] tabular-nums">
            {data.summary.absentToday}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">Marked absent in assigned classes</div>
        </div>

        <div className="dp-card p-4 transition-transform duration-150 hover:-translate-y-0.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#64748B]">Pending Check-in</span>
            <div className="w-8 h-8 rounded-xl bg-[#F4CE62]/25 text-[#9F7A14] flex items-center justify-center">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[#263247] tabular-nums">
            {data.summary.notCheckedInToday}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Awaiting check-in · {data.summary.manualIdToday} manual ID today
          </div>
        </div>
      </div>

      {/* Main 2-Column Content: Today's Classes + Assigned Classes & Divisions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Today's Classes */}
        <div className="dp-card p-5">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center">
                <CalendarDays className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-[#263247]">Today&apos;s Classes</h2>
            </div>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="text-xs font-medium text-[#5B8DEF] hover:underline"
            >
              Full Schedule →
            </button>
          </div>

          {data.todaysClasses.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
              No classes scheduled on your timetable for today.
            </div>
          ) : (
            <div className="space-y-2.5">
              {data.todaysClasses.map((slot) => (
                <div
                  key={slot.id}
                  className="p-3.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60 hover:bg-[#F8FAFF] transition-colors flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-[#263247]">
                        {slot.subjectName}
                      </span>
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[#A78BFA]/15 text-[#6D4CE0]">
                        {slot.startTime}–{slot.endTime}
                      </span>
                    </div>
                    <div className="text-xs text-[#64748B] mt-1">
                      {slot.className} · Division {slot.divisionName}
                      {slot.roomNumber ? ` · ${slot.roomNumber}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenAttendance(slot.classId, slot.divisionId, false)}
                    className="h-8 px-3 rounded-lg bg-white border border-[#DCE5F5] hover:border-[#5B8DEF] text-xs font-medium text-[#263247] shrink-0 transition-colors"
                  >
                    Take Attendance
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Assigned Classes & Divisions */}
        <div className="dp-card p-5">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center">
                <FolderKanban className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-[#263247]">
                Assigned Classes &amp; Divisions
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenReports}
              className="text-xs font-medium text-[#5B8DEF] hover:underline"
            >
              My Reports →
            </button>
          </div>

          {data.assignedClasses.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
              No classes or divisions assigned to your profile yet. Contact your Administrator.
            </div>
          ) : (
            <div className="space-y-2.5">
              {data.assignedClasses.map((card) => {
                const pct =
                  card.studentCount > 0
                    ? Math.round((card.presentToday / card.studentCount) * 100)
                    : 0;
                return (
                  <div
                    key={`${card.classId}-${card.divisionId}`}
                    className="p-3.5 rounded-xl border border-[#E5ECF8] bg-white hover:border-[#5B8DEF]/50 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-[#263247]">
                            {card.className} · Div {card.divisionName}
                          </span>
                          {card.isClassTeacher && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#FFB86B]/20 text-[#9A5B13]">
                              Class Teacher
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#64748B] mt-0.5">
                          {card.subjectName ? `${card.subjectName} · ` : ''}
                          <span className="font-mono">{card.studentCount}</span> students ·{' '}
                          <span className="text-[#379E85] font-medium">{card.presentToday}</span>{' '}
                          present ·{' '}
                          <span className="text-[#D64B4B] font-medium">{card.absentToday}</span>{' '}
                          absent
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenAttendance(card.classId, card.divisionId, false)}
                        className="h-8 px-3 rounded-lg bg-[#5B8DEF]/10 hover:bg-[#5B8DEF] text-[#4373D6] hover:text-white text-xs font-semibold transition-colors shrink-0"
                      >
                        Open Register →
                      </button>
                    </div>
                    <div className="mt-2.5 h-1.5 rounded-full bg-[#EDF2FC] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#55BFA5] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Row: Weekly Timetable + Recent Attendance Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Weekly Timetable */}
        <div className="dp-card p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#FFB86B]/20 text-[#A96012] flex items-center justify-center">
                <BookOpen className="w-4 h-4" />
              </div>
              <h2 className="font-display text-sm font-bold text-[#263247]">My Weekly Timetable</h2>
            </div>
            <span className="text-[11px] font-mono text-[#64748B]">
              {data.weeklyTimetable.length} session(s)
            </span>
          </div>

          {data.weeklyTimetable.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
              No weekly timetable entries assigned yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
              {WEEKDAYS.map((day) => {
                const items = data.weeklyTimetable.filter((w) => w.weekday === day.id);
                const isToday = data.todayWeekday === day.id;
                return (
                  <div
                    key={day.id}
                    className={`rounded-xl border p-3 ${
                      isToday
                        ? 'border-[#5B8DEF]/50 bg-[#5B8DEF]/5'
                        : 'border-[#E5ECF8] bg-[#F8FAFF]/40'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span
                        className={`text-xs font-bold ${
                          isToday ? 'text-[#5B8DEF]' : 'text-[#263247]'
                        }`}
                      >
                        {day.label} {isToday ? '· Today' : ''}
                      </span>
                      <span className="font-mono text-[11px] text-[#64748B]">{items.length}</span>
                    </div>
                    {items.length === 0 ? (
                      <div className="text-[11px] text-[#94A3B8]">No sessions</div>
                    ) : (
                      <div className="space-y-1.5">
                        {items.map((item) => (
                          <div
                            key={item.id}
                            className="p-2 rounded-lg bg-white border border-[#E5ECF8] text-[11px]"
                          >
                            <div className="font-semibold text-[#263247]">{item.subjectName}</div>
                            <div className="text-[#64748B]">
                              {item.className} {item.divisionName}
                            </div>
                            <div className="font-mono text-[#5B8DEF] mt-0.5">
                              {item.startTime}–{item.endTime}
                              {item.roomNumber ? ` · ${item.roomNumber}` : ''}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Recent Attendance Activity */}
        <div className="dp-card p-5">
          <div className="flex items-center gap-2 mb-3.5">
            <div className="w-7 h-7 rounded-lg bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center">
              <Activity className="w-4 h-4" />
            </div>
            <h2 className="font-display text-sm font-bold text-[#263247]">Recent Activity</h2>
          </div>

          {data.recentActivity.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
              No recent activity recorded yet.
            </div>
          ) : (
            <div className="space-y-2">
              {data.recentActivity.map((log) => {
                const isRejected =
                  log.result.toLowerCase().includes('reject') ||
                  log.result.toLowerCase().includes('invalid') ||
                  log.result.toLowerCase().includes('absent');
                return (
                  <div
                    key={log.id}
                    className="p-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/50 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#263247] truncate">{log.action}</span>
                      <span
                        className={`font-mono text-[10.5px] shrink-0 ${
                          isRejected ? 'text-[#D64B4B]' : 'text-[#379E85]'
                        }`}
                      >
                        {log.result}
                      </span>
                    </div>
                    {log.referenceText && (
                      <div className="text-[11px] text-[#64748B] mt-0.5 truncate">
                        {log.referenceText}
                      </div>
                    )}
                    <div className="text-[10.5px] font-mono text-[#94A3B8] mt-0.5">
                      {new Date(log.createdAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
