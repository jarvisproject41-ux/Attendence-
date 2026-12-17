import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Clock,
  FolderKanban,
  GraduationCap,
  MessageSquare,
  Palette,
  QrCode,
  Shield,
  UserCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { BrandMark, displayInstituteName, useBranding } from '../lib/branding.tsx';
import type { ActivityLogItem, AuthUser, OrganizationInfo } from '../types.ts';
import { SmsManagementSection } from './SmsManagementSection.tsx';

interface AdminDashboardData {
  todayDate: string;
  summary: {
    totalClasses: number;
    totalDivisions: number;
    totalTeachers: number;
    totalStudents: number;
    presentToday: number;
    absentToday: number;
    notCheckedInToday: number;
    attendancePercentage: number;
    photoVerifiedToday: number;
    manualIdToday: number;
  };
  classOverview: Array<{
    id: number;
    name: string;
    academicYear: string;
    firstDivisionId: number | null;
    divisionCount: number;
    totalStudents: number;
    presentToday: number;
    absentToday: number;
  }>;
  todaysSchedule: Array<{
    id: number;
    classId: number;
    className: string;
    divisionId: number;
    divisionName: string;
    subjectName: string;
    teacherName: string;
    startTime: string;
    endTime: string;
    roomNumber: string;
  }>;
  recentLogs: ActivityLogItem[];
}

interface AdminDashboardViewProps {
  user: AuthUser;
  organization: OrganizationInfo | null;
  unreadMessages?: number;
  onOpenMessages?: () => void;
  onOpenBranding?: () => void;
  onOpenAttendance: (classId: number, divisionId: number, autoOpenScanner?: boolean) => void;
  onNavigate: (
    tab: 'classes' | 'students' | 'teachers' | 'admins' | 'reports' | 'schedule' | 'logs'
  ) => void;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({
  user,
  organization,
  unreadMessages = 0,
  onOpenMessages,
  onOpenBranding,
  onOpenAttendance,
  onNavigate,
}) => {
  const { branding } = useBranding();
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<AdminDashboardData>('/api/system/admin-dashboard');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  if (loading && !data) {
    return (
      <div className="max-w-6xl mx-auto py-16 text-center text-xs text-[#64748B]">
        Loading school overview...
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

  const firstClassWithDiv = data.classOverview.find((c) => c.firstDivisionId !== null);

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Header Banner */}
      <div className="dp-card p-5 sm:p-6 bg-gradient-to-r from-white via-white to-[#A78BFA]/10">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <BrandMark size="lg" className="mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-semibold text-[#5B8DEF] truncate">
                {displayInstituteName(organization?.name, branding)} · Academic Year{' '}
                {organization?.academicYear || '2026-2027'}
              </div>
              <h1 className="font-display text-2xl font-bold text-[#263247] tracking-tight">
                Hello, {user.fullName}
              </h1>
              <p className="text-xs text-[#64748B]">
                {new Date().toLocaleDateString('en-US', {
                  weekday: 'long',
                  month: 'long',
                  day: 'numeric',
                })}{' '}
                · Live school attendance &amp; verification overview
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {firstClassWithDiv && firstClassWithDiv.firstDivisionId && (
              <button
                type="button"
                onClick={() =>
                  onOpenAttendance(firstClassWithDiv.id, firstClassWithDiv.firstDivisionId!, true)
                }
                className="h-10 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-colors"
              >
                <QrCode className="w-4 h-4" />
                <span>Quick QR Scanner</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('students')}
              className="h-10 px-4 rounded-xl bg-[#55BFA5] hover:bg-[#44AD93] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-colors"
            >
              <GraduationCap className="w-4 h-4" />
              <span>Manage Students</span>
            </button>
            {onOpenMessages && (
              <button
                type="button"
                onClick={onOpenMessages}
                className="h-10 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <MessageSquare className="w-4 h-4 text-[#5B8DEF]" />
                <span>Messages</span>
                {unreadMessages > 0 && (
                  <span className="font-mono text-[10.5px] px-1.5 py-0.2 rounded-md bg-[#5B8DEF] text-white font-bold tabular-nums">
                    {unreadMessages}
                  </span>
                )}
              </button>
            )}
            {onOpenBranding && (
              <button
                type="button"
                onClick={onOpenBranding}
                className="h-10 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <Palette className="w-4 h-4 text-[#5B8DEF]" />
                <span>Branding Settings</span>
              </button>
            )}
            {user.isSuperAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('admins')}
                className="h-10 px-3.5 rounded-xl border border-[#A78BFA]/45 bg-[#A78BFA]/10 hover:bg-[#A78BFA]/20 text-[#4B32A3] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Shield className="w-3.5 h-3.5 text-[#7C5CE6]" />
                <span>Manage Admins</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('teachers')}
              className="h-10 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <UserPlus className="w-3.5 h-3.5 text-[#A78BFA]" />
              <span>{user.isSuperAdmin ? 'Manage Teachers' : 'Teachers'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* School Metric Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Classes</span>
            <span className="w-7 h-7 rounded-lg bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center">
              <FolderKanban className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#263247] tabular-nums">
            {data.summary.totalClasses}
          </div>
          <div className="text-[10.5px] text-[#64748B]">{data.summary.totalDivisions} divisions</div>
        </div>

        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Teachers</span>
            <span className="w-7 h-7 rounded-lg bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center">
              <UserCheck className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#263247] tabular-nums">
            {data.summary.totalTeachers}
          </div>
          <div className="text-[10.5px] text-[#64748B]">Active faculty</div>
        </div>

        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Students</span>
            <span className="w-7 h-7 rounded-lg bg-[#FFB86B]/20 text-[#A96012] flex items-center justify-center">
              <GraduationCap className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#263247] tabular-nums">
            {data.summary.totalStudents}
          </div>
          <div className="text-[10.5px] text-[#64748B]">Total enrolled</div>
        </div>

        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Present Today</span>
            <span className="w-7 h-7 rounded-lg bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center">
              <CheckCircle2 className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#379E85] tabular-nums">
            {data.summary.presentToday}
          </div>
          <div className="text-[10.5px] text-[#64748B]">
            {data.summary.attendancePercentage}% rate
          </div>
        </div>

        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Absent Today</span>
            <span className="w-7 h-7 rounded-lg bg-[#EF6B6B]/15 text-[#D64B4B] flex items-center justify-center">
              <XCircle className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#D64B4B] tabular-nums">
            {data.summary.absentToday}
          </div>
          <div className="text-[10.5px] text-[#64748B]">Marked absent</div>
        </div>

        <div className="dp-card p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#64748B]">Pending</span>
            <span className="w-7 h-7 rounded-lg bg-[#F4CE62]/25 text-[#9F7A14] flex items-center justify-center">
              <Clock className="w-3.5 h-3.5" />
            </span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-bold text-[#263247] tabular-nums">
            {data.summary.notCheckedInToday}
          </div>
          <div className="text-[10.5px] text-[#64748B]">Not checked in</div>
        </div>
      </div>

      {/* Main Content */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Classes Overview */}
        <div className="dp-card p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center">
                <FolderKanban className="w-4 h-4" />
              </span>
              <h2 className="font-display text-sm font-bold text-[#263247]">
                Class Registers &amp; Today&apos;s Check-ins
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('classes')}
              className="text-xs font-medium text-[#5B8DEF] hover:underline"
            >
              All Classes →
            </button>
          </div>

          {data.classOverview.length === 0 ? (
            <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
              No classes created yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {data.classOverview.map((cls) => {
                const pct =
                  cls.totalStudents > 0 ? Math.round((cls.presentToday / cls.totalStudents) * 100) : 0;
                return (
                  <div
                    key={cls.id}
                    className="p-3.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/45 hover:border-[#5B8DEF]/50 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm text-[#263247]">{cls.name}</div>
                        <div className="text-[11px] text-[#64748B] mt-0.5">
                          {cls.divisionCount} division(s) · {cls.totalStudents} students
                        </div>
                      </div>
                      {cls.firstDivisionId && (
                        <button
                          type="button"
                          onClick={() => onOpenAttendance(cls.id, cls.firstDivisionId!, false)}
                          className="text-xs font-semibold text-[#5B8DEF] hover:underline shrink-0"
                        >
                          Open →
                        </button>
                      )}
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-[11px] font-mono">
                      <span className="text-[#379E85]">{cls.presentToday} present</span>
                      <span className="text-[#D64B4B]">{cls.absentToday} absent</span>
                    </div>
                    <div className="mt-1.5 h-1.5 rounded-full bg-[#EDF2FC] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#55BFA5]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Today's Schedule */}
          <div className="mt-5 pt-4 border-t border-[#EDF2FC]">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-[#FFB86B]/20 text-[#A96012] flex items-center justify-center">
                  <CalendarDays className="w-3.5 h-3.5" />
                </span>
                <h3 className="font-display text-xs font-bold text-[#263247]">
                  Today&apos;s Scheduled Sessions
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('schedule')}
                className="text-xs font-medium text-[#5B8DEF] hover:underline"
              >
                Manage Schedule →
              </button>
            </div>

            {data.todaysSchedule.length === 0 ? (
              <p className="text-xs text-[#64748B]">No timetable sessions scheduled for today.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {data.todaysSchedule.slice(0, 4).map((slot) => (
                  <div
                    key={slot.id}
                    className="p-2.5 rounded-xl border border-[#E5ECF8] bg-white text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#263247] truncate">
                        {slot.subjectName} · {slot.className} {slot.divisionName}
                      </div>
                      <div className="text-[11px] text-[#64748B] truncate">
                        {slot.teacherName}
                        {slot.roomNumber ? ` · ${slot.roomNumber}` : ''}
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#5B8DEF] shrink-0">
                      {slot.startTime}–{slot.endTime}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Recent Activity + Reports Link */}
        <div className="dp-card p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3.5">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center">
                  <Activity className="w-4 h-4" />
                </span>
                <h2 className="font-display text-sm font-bold text-[#263247]">Recent Activity</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('logs')}
                className="text-xs font-medium text-[#5B8DEF] hover:underline"
              >
                All Logs →
              </button>
            </div>

            {data.recentLogs.length === 0 ? (
              <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
                No activity logs recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {data.recentLogs.slice(0, 6).map((log) => (
                  <div
                    key={log.id}
                    className="p-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/50 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#263247] truncate">{log.action}</span>
                      <span className="font-mono text-[10.5px] text-[#379E85] shrink-0">
                        {log.result}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                      {log.userName} {log.referenceText ? `· ${log.referenceText}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="mt-4 w-full h-9 rounded-xl bg-[#FFB86B]/20 hover:bg-[#FFB86B]/30 text-[#8B4D0B] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors"
          >
            <BarChart3 className="w-4 h-4" />
            <span>View Attendance Reports</span>
          </button>
        </div>
      </div>

      {/* Automatic Parent SMS Management Section */}
      <SmsManagementSection />
    </div>
  );
};
