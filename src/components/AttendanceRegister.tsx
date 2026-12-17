import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Filter,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Plus,
  QrCode,
  ScanLine,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { downloadCsv } from '../lib/exportUtils.ts';
import type {
  AttendanceRow,
  AuthUser,
  ClassItem,
  GeneratedStudentCredentials,
  SmsDispatchOutcome,
} from '../types.ts';
import { CsvImportModal } from './CsvImportModal.tsx';
import {
  PhotoVerificationModal,
  type ScanCompletionFeedback,
} from './PhotoVerificationModal.tsx';
import { QrPassModal } from './QrPassModal.tsx';
import { StudentCredentialsModal } from './StudentCredentialsModal.tsx';
import { StudentDetailModal } from './StudentDetailModal.tsx';
import { StudentFormModal } from './StudentFormModal.tsx';

interface AttendanceRegisterProps {
  user: AuthUser;
  classes: ClassItem[];
  selectedClassId: number | null;
  selectedDivisionId: number | null;
  autoOpenScanner?: boolean;
  onScannerAutoOpened?: () => void;
  onSelectClassDivision: (classId: number, divisionId: number) => void;
  onGoToAllClasses: () => void;
  onRefreshClasses: () => void;
  onMessageStudent?: (studentId: number) => void;
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatReadableDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatMonthYear(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const AttendanceRegister: React.FC<AttendanceRegisterProps> = ({
  user,
  classes,
  selectedClassId,
  selectedDivisionId,
  autoOpenScanner = false,
  onScannerAutoOpened,
  onSelectClassDivision,
  onGoToAllClasses,
  onRefreshClasses,
  onMessageStudent,
}) => {
  const activeClass = classes.find((c) => c.id === selectedClassId) || classes[0] || null;
  const activeDivision =
    activeClass?.divisions.find((d) => d.id === selectedDivisionId) ||
    activeClass?.divisions[0] ||
    null;

  const canMarkAttendance =
    user.role === 'admin' || (user.teacherPermissions?.canMarkAttendance ?? true);
  const canScanQr = user.role === 'admin' || (user.teacherPermissions?.canScanQr ?? true);
  const canManualVerify =
    user.role === 'admin' || (user.teacherPermissions?.canManualVerify ?? true);

  const [selectedDate, setSelectedDate] = useState<string>(getTodayIso);
  const [filterTab, setFilterTab] = useState<'all' | 'checked_in' | 'not_checked_in'>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'roll' | 'name' | 'time'>('roll');
  const [quickAddName, setQuickAddName] = useState('');

  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [counts, setCounts] = useState({ total: 0, checkedIn: 0, notCheckedIn: 0, absent: 0 });
  const [sessionQrToken, setSessionQrToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [smsFeedback, setSmsFeedback] = useState<ScanCompletionFeedback | null>(null);

  const [showClassDropdown, setShowClassDropdown] = useState(false);
  const [showCheckInDropdown, setShowCheckInDropdown] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showMonthInput, setShowMonthInput] = useState(false);
  const [activeRowMenuId, setActiveRowMenuId] = useState<number | null>(null);

  const [showScannerModal, setShowScannerModal] = useState(false);
  const [manualIdStudent, setManualIdStudent] = useState<AttendanceRow | null>(null);
  const [showClassQrModal, setShowClassQrModal] = useState(false);
  const [qrStudentModal, setQrStudentModal] = useState<AttendanceRow | null>(null);
  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [addPrefillName, setAddPrefillName] = useState('');
  const [detailStudentId, setDetailStudentId] = useState<number | null>(null);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [generatedCredentials, setGeneratedCredentials] =
    useState<GeneratedStudentCredentials | null>(null);

  const loadRegister = useCallback(async () => {
    if (!activeClass || !activeDivision) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        classId: String(activeClass.id),
        divisionId: String(activeDivision.id),
        date: selectedDate,
        filter: filterTab,
        search,
        sort: sortBy,
      });
      const res = await apiRequest<{
        counts: { total: number; checkedIn: number; notCheckedIn: number; absent: number };
        rows: AttendanceRow[];
        sessionQrToken: string;
      }>(`/api/attendance?${params.toString()}`);
      setCounts(res.counts);
      setRows(res.rows);
      setSessionQrToken(res.sessionQrToken);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load attendance register');
    } finally {
      setLoading(false);
    }
  }, [activeClass, activeDivision, selectedDate, filterTab, search, sortBy]);

  useEffect(() => {
    loadRegister();
  }, [loadRegister]);

  useEffect(() => {
    if (autoOpenScanner && activeClass && activeDivision) {
      if (canScanQr) {
        setManualIdStudent(null);
        setShowScannerModal(true);
      } else {
        setError('QR scanning permission is disabled for your teacher account.');
      }
      onScannerAutoOpened?.();
    }
  }, [autoOpenScanner, activeClass, activeDivision, canScanQr, onScannerAutoOpened]);

  const dateStrip = useMemo(() => {
    const out: string[] = [];
    for (let i = -3; i <= 3; i++) {
      out.push(shiftIsoDate(selectedDate, i));
    }
    return out;
  }, [selectedDate]);

  const handleMarkStatus = async (
    studentId: number,
    status: 'present' | 'absent' | 'not_checked_in',
    isCorrection = false
  ) => {
    setActiveRowMenuId(null);
    if (!canMarkAttendance) {
      setError('Manual attendance marking permission is disabled for your account.');
      return;
    }
    try {
      const res = await apiRequest<{ smsOutcome?: SmsDispatchOutcome | null }>(
        '/api/attendance/mark',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId,
            attendanceDate: selectedDate,
            status,
            isCorrection,
          }),
        }
      );
      if (status === 'present') {
        const stu = rows.find((r) => r.studentId === studentId);
        setSmsFeedback({
          action: 'check_in',
          studentName: stu?.fullName || 'Student',
          smsOutcome: res.smsOutcome || null,
        });
      }
      await loadRegister();
      onRefreshClasses();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update attendance');
    }
  };

  const handleCheckOut = async (studentId: number) => {
    setActiveRowMenuId(null);
    if (!canMarkAttendance) {
      setError('Manual attendance marking permission is disabled for your account.');
      return;
    }
    try {
      const res = await apiRequest<{ smsOutcome?: SmsDispatchOutcome | null }>(
        '/api/attendance/checkout',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId,
            attendanceDate: selectedDate,
            method: 'manual_register',
          }),
        }
      );
      const stu = rows.find((r) => r.studentId === studentId);
      setSmsFeedback({
        action: 'check_out',
        studentName: stu?.fullName || 'Student',
        smsOutcome: res.smsOutcome || null,
      });
      await loadRegister();
      onRefreshClasses();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record check-out');
    }
  };

  const handleBulkAction = async (action: 'check_in_all' | 'check_out_all' | 'reset_all') => {
    if (!activeClass || !activeDivision) return;
    setShowCheckInDropdown(false);
    if (!canMarkAttendance) {
      setError('Manual attendance marking permission is disabled for your account.');
      return;
    }
    try {
      await apiRequest('/api/attendance/bulk', {
        method: 'POST',
        body: JSON.stringify({
          classId: activeClass.id,
          divisionId: activeDivision.id,
          attendanceDate: selectedDate,
          action,
        }),
      });
      await loadRegister();
      onRefreshClasses();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bulk action failed');
    }
  };

  const handleExportRegisterCsv = () => {
    if (!activeClass || !activeDivision) return;
    downloadCsv(
      `attendance_${activeClass.name.replace(/\s+/g, '_')}_${activeDivision.name}_${selectedDate}.csv`,
      [
        'Student Name',
        'Roll Number',
        'Division',
        'Date',
        'Status',
        'Check-in Time',
        'Check-out Time',
        'Verification',
      ],
      rows.map((r) => [
        r.fullName,
        r.rollNumber,
        r.divisionName,
        selectedDate,
        r.status,
        r.checkInTime ? new Date(r.checkInTime).toLocaleTimeString() : '—',
        r.checkOutTime ? new Date(r.checkOutTime).toLocaleTimeString() : '—',
        r.verificationMethod,
      ])
    );
  };

  if (!activeClass || !activeDivision) {
    return (
      <div className="dp-card max-w-2xl mx-auto py-12 px-6 text-center">
        <h2 className="font-display text-lg font-bold text-[#263247]">
          No classes available yet
        </h2>
        <p className="text-xs text-[#64748B] mt-1 mb-4">
          {user.role === 'admin'
            ? 'Create a class and division in All Classes to open the digital attendance register.'
            : 'Ask your Administrator to assign you to a class and division.'}
        </p>
        <button
          type="button"
          onClick={onGoToAllClasses}
          className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold transition-colors"
        >
          Go to All Classes
        </button>
      </div>
    );
  }

  const classInitials = activeClass.name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="max-w-[940px] mx-auto">
      {/* Top breadcrumb */}
      <div className="mb-3">
        <button
          type="button"
          onClick={onGoToAllClasses}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F1F5FF] text-xs font-medium text-[#263247] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[#5B8DEF]" />
          <span>All Classes</span>
        </button>
      </div>

      {/* Top Class Header Row (Clean OneTap Register Layout) */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#5B8DEF]/15 border border-[#5B8DEF]/30 flex items-center justify-center text-xs font-bold text-[#4373D6] shrink-0">
            {classInitials}
          </div>

          <div>
            <div className="flex items-center gap-2 relative">
              <button
                type="button"
                onClick={() => setShowClassDropdown((v) => !v)}
                className="flex items-center gap-1.5 font-display text-xl font-bold text-[#263247] hover:text-[#5B8DEF] tracking-tight transition-colors"
              >
                <span>{activeClass.name}</span>
                <ChevronDown className="w-4 h-4 text-[#64748B]" />
              </button>

              {user.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => {
                    setAddPrefillName('');
                    setShowAddStudentModal(true);
                  }}
                  title="Register new student"
                  className="w-6 h-6 rounded-full bg-[#5B8DEF] text-white flex items-center justify-center hover:bg-[#4A7CE0] transition-colors shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}

              {showClassDropdown && (
                <div className="absolute left-0 top-9 z-30 w-64 max-h-80 overflow-y-auto bg-white border border-[#E5ECF8] rounded-2xl shadow-lg py-1.5">
                  {classes.map((cls) => (
                    <div key={cls.id} className="px-2 py-1">
                      <div className="px-2 py-1 text-[11px] font-semibold text-[#64748B]">
                        {cls.name}
                      </div>
                      <div className="space-y-0.5">
                        {cls.divisions.map((div) => {
                          const isCurrent =
                            cls.id === activeClass.id && div.id === activeDivision.id;
                          return (
                            <button
                              key={div.id}
                              type="button"
                              onClick={() => {
                                onSelectClassDivision(cls.id, div.id);
                                setShowClassDropdown(false);
                              }}
                              className={`w-full text-left px-2.5 py-1.5 rounded-xl text-xs flex items-center justify-between transition-colors ${
                                isCurrent
                                  ? 'bg-[#5B8DEF]/12 font-semibold text-[#4373D6]'
                                  : 'text-[#263247] hover:bg-[#F8FAFF]'
                              }`}
                            >
                              <span>Section {div.name}</span>
                              <span className="font-mono text-[11px] text-[#64748B]">
                                {div.studentCount ?? 0}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="text-xs text-[#64748B] mt-0.5 flex items-center gap-1.5">
              <span className="underline decoration-[#CBD5E1] underline-offset-2">
                {formatReadableDate(selectedDate)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-[#263247]">Section {activeDivision.name}</span>
            </div>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 relative">
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowCheckInDropdown((v) => !v)}
              className="h-9 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shadow-xs"
            >
              <span>Check people in</span>
              <ChevronDown className="w-3.5 h-3.5 text-white/80" />
            </button>

            {showCheckInDropdown && (
              <div className="absolute right-0 top-10 z-30 w-64 bg-white border border-[#E5ECF8] rounded-2xl shadow-lg py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowCheckInDropdown(false);
                    setShowClassQrModal(true);
                  }}
                  className="w-full px-3.5 py-2 text-left hover:bg-[#F8FAFF] flex items-start gap-2.5"
                >
                  <QrCode className="w-4 h-4 text-[#5B8DEF] mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-medium text-[#263247]">Show QR code</div>
                    <div className="text-[11px] text-[#64748B]">
                      For students to view class check-in code
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!canScanQr}
                  onClick={() => {
                    setShowCheckInDropdown(false);
                    setManualIdStudent(null);
                    setShowScannerModal(true);
                  }}
                  className="w-full px-3.5 py-2 text-left hover:bg-[#F8FAFF] flex items-start gap-2.5 disabled:opacity-45"
                >
                  <ScanLine className="w-4 h-4 text-[#55BFA5] mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-medium text-[#263247]">Scan a pass</div>
                    <div className="text-[11px] text-[#64748B]">
                      {canScanQr
                        ? 'Scan student QR & verify live photo'
                        : 'QR scanning permission disabled'}
                    </div>
                  </div>
                </button>

                <div className="my-1 border-t border-[#EDF2FC]" />

                <button
                  type="button"
                  disabled={!canMarkAttendance}
                  onClick={() => handleBulkAction('check_in_all')}
                  className="w-full px-3.5 py-2 text-left hover:bg-[#F8FAFF] flex items-center gap-2.5 text-xs font-medium text-[#263247] disabled:opacity-45"
                >
                  <Check className="w-4 h-4 text-[#55BFA5]" />
                  <span>Check in all</span>
                </button>

                <button
                  type="button"
                  disabled={!canMarkAttendance}
                  onClick={() => handleBulkAction('check_out_all')}
                  className="w-full px-3.5 py-2 text-left hover:bg-[#F8FAFF] flex items-center gap-2.5 text-xs font-medium text-[#263247] disabled:opacity-45"
                >
                  <LogOut className="w-4 h-4 text-[#A78BFA]" />
                  <span>Check out all checked-in</span>
                </button>

                <button
                  type="button"
                  disabled={!canMarkAttendance}
                  onClick={() => handleBulkAction('reset_all')}
                  className="w-full px-3.5 py-2 text-left hover:bg-[#F8FAFF] flex items-center gap-2.5 text-xs text-[#64748B] disabled:opacity-45"
                >
                  <X className="w-4 h-4 text-[#EF6B6B]" />
                  <span>Reset check-ins for date</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={!canScanQr}
            onClick={() => {
              setManualIdStudent(null);
              setShowScannerModal(true);
            }}
            title={
              canScanQr
                ? 'Open QR Scanner & Photo Verification'
                : 'QR scanning permission disabled'
            }
            className="h-9 w-9 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#5B8DEF] disabled:opacity-40 transition-colors"
          >
            <ScanLine className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleExportRegisterCsv}
            title="Export Register CSV"
            className="h-9 w-9 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#55BFA5] transition-colors"
          >
            <FileSpreadsheet className="w-4 h-4" />
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowMoreMenu((v) => !v)}
              title="More options"
              className="h-9 w-9 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#263247] transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {showMoreMenu && (
              <div className="absolute right-0 top-10 z-30 w-48 bg-white border border-[#E5ECF8] rounded-2xl shadow-lg py-1">
                {user.role === 'admin' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        setAddPrefillName('');
                        setShowAddStudentModal(true);
                      }}
                      className="w-full px-3 py-2 text-left text-xs text-[#263247] hover:bg-[#F8FAFF]"
                    >
                      Register Student with Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        setShowCsvModal(true);
                      }}
                      className="w-full px-3 py-2 text-left text-xs text-[#263247] hover:bg-[#F8FAFF]"
                    >
                      Import CSV Roster
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    handleExportRegisterCsv();
                  }}
                  className="w-full px-3 py-2 text-left text-xs text-[#263247] hover:bg-[#F8FAFF]"
                >
                  Export Today&apos;s CSV
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Date Navigation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 mb-4">
        <div className="relative flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowMonthInput((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#263247] hover:text-[#5B8DEF] px-2.5 py-1.5 rounded-xl bg-white border border-[#E5ECF8] transition-colors"
          >
            <Calendar className="w-3.5 h-3.5 text-[#5B8DEF]" />
            <span>{formatMonthYear(selectedDate)}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
          </button>

          {showMonthInput && (
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
                setShowMonthInput(false);
              }}
              className="h-8 px-2 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
            />
          )}
        </div>

        <div className="flex items-center gap-1 sm:gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftIsoDate(d, -1))}
            className="p-1.5 rounded-xl text-[#64748B] hover:text-[#263247] hover:bg-white"
            aria-label="Previous date"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-1 sm:gap-2">
            {dateStrip.map((iso) => {
              const dayNum = Number(iso.slice(8, 10));
              const isSelected = iso === selectedDate;
              const isToday = iso === getTodayIso();
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => setSelectedDate(iso)}
                  className={`h-8 min-w-[36px] px-2 rounded-xl text-xs font-mono tabular-nums flex items-center justify-center gap-1 transition-colors ${
                    isSelected
                      ? 'border border-[#55BFA5]/40 bg-white font-semibold text-[#263247] shadow-xs'
                      : 'text-[#64748B] hover:bg-white hover:text-[#263247]'
                  }`}
                >
                  {isToday && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#55BFA5] shrink-0" />
                  )}
                  <span
                    className={
                      isSelected
                        ? 'px-1.5 py-0.5 rounded-md bg-[#55BFA5] text-white font-semibold'
                        : ''
                    }
                  >
                    {dayNum}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftIsoDate(d, 1))}
            className="p-1.5 rounded-xl text-[#64748B] hover:text-[#263247] hover:bg-white"
            aria-label="Next date"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {smsFeedback && smsFeedback.action !== 'rejected' && (
        <div
          className={`mb-4 p-3 rounded-xl border text-xs flex items-start justify-between gap-3 ${
            smsFeedback.smsOutcome?.status === 'failed'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : smsFeedback.smsOutcome?.disabled
                ? 'bg-[#F8FAFF] border-[#DCE5F5] text-[#263247]'
                : smsFeedback.action === 'check_out'
                  ? 'bg-[#A78BFA]/10 border-[#A78BFA]/35 text-[#263247]'
                  : 'bg-[#55BFA5]/12 border-[#55BFA5]/35 text-[#263247]'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <MessageSquare
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                smsFeedback.smsOutcome?.status === 'failed'
                  ? 'text-amber-600'
                  : smsFeedback.action === 'check_out'
                    ? 'text-[#6D4CD9]'
                    : 'text-[#2E856F]'
              }`}
            />
            <div className="min-w-0">
              <div className="font-semibold flex flex-wrap items-center gap-1.5">
                <span>
                  {smsFeedback.action === 'check_in'
                    ? `${smsFeedback.studentName} checked in`
                    : `${smsFeedback.studentName} checked out`}
                </span>
                {(smsFeedback.smsOutcome?.status === 'sent' ||
                  smsFeedback.smsOutcome?.status === 'delivered') && (
                  <span className="px-1.5 py-0.5 rounded bg-[#55BFA5]/20 text-[#2E856F] font-mono text-[10px]">
                    SMS {smsFeedback.smsOutcome.status.toUpperCase()}
                  </span>
                )}
                {(smsFeedback.smsOutcome?.status === 'pending' ||
                  smsFeedback.smsOutcome?.status === 'sending') && (
                  <span className="px-1.5 py-0.5 rounded bg-[#5B8DEF]/15 text-[#4373D6] font-mono text-[10px]">
                    QUEUED FOR SIM ({smsFeedback.smsOutcome.status.toUpperCase()})
                  </span>
                )}
              </div>
              {smsFeedback.smsOutcome?.triggered && smsFeedback.smsOutcome.status !== 'failed' && (
                <div className="text-[#475569] mt-0.5 whitespace-pre-wrap">
                  {smsFeedback.smsOutcome.recipientPhone ? (
                    <>
                      To {smsFeedback.smsOutcome.recipientPhone}: &ldquo;
                      {smsFeedback.smsOutcome.messageBody}&rdquo;
                    </>
                  ) : null}
                  {smsFeedback.smsOutcome.status === 'pending' &&
                    smsFeedback.smsOutcome.gatewayProvider === 'android_sim' && (
                      <span className="block text-[11px] text-[#64748B] mt-0.5">
                        {smsFeedback.smsOutcome.gatewayOnline
                          ? 'Dispatched to your online Android SIM gateway queue.'
                          : 'Saved as Pending — will send once your Android SIM gateway phone connects.'}
                      </span>
                    )}
                  {smsFeedback.smsOutcome.adminNotified && smsFeedback.smsOutcome.adminPhone && (
                    <span className="block text-[11px] text-[#64748B] mt-0.5">
                      Admin alert ({smsFeedback.smsOutcome.adminPhone}):{' '}
                      {smsFeedback.smsOutcome.adminStatus}
                    </span>
                  )}
                </div>
              )}
              {smsFeedback.smsOutcome?.status === 'failed' && (
                <div className="text-amber-800 mt-0.5">
                  SMS could not be sent: {smsFeedback.smsOutcome.errorMessage}
                </div>
              )}
              {smsFeedback.smsOutcome?.duplicatePrevented && (
                <div className="text-[#64748B] mt-0.5">
                  Attendance SMS was already recorded for this event today.
                </div>
              )}
              {smsFeedback.smsOutcome?.disabled && (
                <div className="text-[#64748B] mt-0.5">
                  Automatic attendance SMS is currently disabled in Admin Settings.
                </div>
              )}
              {smsFeedback.smsOutcome?.unverifiedSampleContact && (
                <div className="text-[#64748B] mt-0.5">
                  Attendance recorded. Parent SMS stays paused until this student&apos;s parent
                  contact is updated and verified.
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSmsFeedback(null)}
            className="p-1 rounded-lg text-[#94A3B8] hover:text-[#263247] shrink-0"
            aria-label="Dismiss message notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Digital Class Register Card (Preserves clean OneTap simplicity) */}
      <div className="dp-card overflow-visible">
        {/* Filter Tabs + Search Row */}
        <div className="p-3 border-b border-[#EDF2FC] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 text-xs">
            <button
              type="button"
              onClick={() => setFilterTab('all')}
              className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors tabular-nums ${
                filterTab === 'all'
                  ? 'bg-[#5B8DEF]/12 text-[#4373D6]'
                  : 'text-[#64748B] hover:text-[#263247]'
              }`}
            >
              All <span className="ml-1 font-mono">{counts.total}</span>
            </button>
            <span className="text-[#E5ECF8]">|</span>
            <button
              type="button"
              onClick={() => setFilterTab('checked_in')}
              className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors tabular-nums ${
                filterTab === 'checked_in'
                  ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                  : 'text-[#64748B] hover:text-[#263247]'
              }`}
            >
              Checked in <span className="ml-1 font-mono">{counts.checkedIn}</span>
            </button>
            <span className="text-[#E5ECF8]">|</span>
            <button
              type="button"
              onClick={() => setFilterTab('not_checked_in')}
              className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors tabular-nums ${
                filterTab === 'not_checked_in'
                  ? 'bg-[#F4CE62]/25 text-[#8A6709]'
                  : 'text-[#64748B] hover:text-[#263247]'
              }`}
            >
              Not checked in <span className="ml-1 font-mono">{counts.notCheckedIn}</span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, roll, code, or admission"
                className="w-full h-8 pl-8 pr-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setSortBy((s) => (s === 'roll' ? 'name' : s === 'name' ? 'time' : 'roll'))
              }
              title={`Sort: ${sortBy}`}
              className="h-8 px-2.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs text-[#64748B] flex items-center gap-1"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#5B8DEF]" />
              <span className="hidden sm:inline capitalize">{sortBy}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setFilterTab((f) =>
                  f === 'all' ? 'not_checked_in' : f === 'not_checked_in' ? 'checked_in' : 'all'
                )
              }
              title="Cycle status filter"
              className="h-8 w-8 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] flex items-center justify-center text-[#64748B]"
            >
              <Filter className="w-3.5 h-3.5 text-[#A78BFA]" />
            </button>
          </div>
        </div>

        {/* Compact Student Rows */}
        {loading && rows.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#94A3B8]">
            Loading class register...
          </div>
        ) : rows.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#64748B]">
            No students match this filter in {activeClass.name} - Division {activeDivision.name}.
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5FF]">
            {rows.map((row) => {
              const isPresent = row.status === 'present';
              const isAbsent = row.status === 'absent';
              const initials = row.fullName
                .split(' ')
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase();

              return (
                <div
                  key={row.studentId}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#F8FAFF]/90 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {/* Circular Attendance Checkbox */}
                    <button
                      type="button"
                      disabled={!canMarkAttendance}
                      onClick={() =>
                        handleMarkStatus(
                          row.studentId,
                          isPresent ? 'not_checked_in' : 'present'
                        )
                      }
                      aria-label={
                        isPresent ? `Uncheck ${row.fullName}` : `Mark ${row.fullName} present`
                      }
                      title={
                        !canMarkAttendance
                          ? 'Attendance marking permission disabled'
                          : isPresent
                            ? 'Mark not checked in'
                            : 'Mark present'
                      }
                      className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-colors disabled:opacity-50 ${
                        isPresent
                          ? 'bg-[#55BFA5] text-white shadow-xs'
                          : isAbsent
                            ? 'border-2 border-[#EF6B6B]/60 bg-[#EF6B6B]/12 text-[#D64B4B]'
                            : 'border border-[#CBD5E1] bg-white hover:border-[#5B8DEF]'
                      }`}
                    >
                      {isPresent && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                      {isAbsent && <X className="w-3 h-3 stroke-[2.5]" />}
                    </button>

                    {/* Circular Avatar / Registered Photo */}
                    <button
                      type="button"
                      onClick={() => setDetailStudentId(row.studentId)}
                      className="w-8 h-8 rounded-full border border-[#DCE5F5] bg-[#EEF3FE] overflow-hidden flex items-center justify-center text-[11px] font-semibold text-[#4373D6] shrink-0"
                    >
                      {row.photoPreview ? (
                        <img
                          src={row.photoPreview}
                          alt={row.fullName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span>{initials}</span>
                      )}
                    </button>

                    {/* Name, Roll, Division & Check-in time */}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setDetailStudentId(row.studentId)}
                          className="text-[13.5px] font-medium text-[#263247] hover:text-[#5B8DEF] hover:underline truncate"
                        >
                          {row.fullName}
                        </button>
                        {onMessageStudent && (
                          <button
                            type="button"
                            onClick={() => onMessageStudent(row.studentId)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[#DCE5F5] bg-white hover:bg-[#E8F0FE] text-[10.5px] font-medium text-[#5B8DEF] shrink-0 transition-colors"
                            title={`Message ${row.fullName}`}
                            aria-label={`Message ${row.fullName}`}
                          >
                            <MessageSquare className="w-3 h-3" />
                            <span className="hidden sm:inline">Message</span>
                          </button>
                        )}
                        <span className="font-mono text-[11px] text-[#64748B]">
                          Roll {row.rollNumber} · {row.divisionName}
                        </span>
                        {isPresent && row.verificationMethod === 'qr_photo_verification' && (
                          <span className="text-[11px] font-medium text-[#379E85]">
                            · Photo verified
                          </span>
                        )}
                        {isPresent && row.verificationMethod === 'manual_id_verification' && (
                          <span className="text-[11px] font-medium text-[#5B8DEF]">
                            · Manual ID
                          </span>
                        )}
                        {row.verificationStatus === 'rejected' && !isPresent && (
                          <span className="text-[11px] font-medium text-[#D64B4B]">
                            · Verification rejected
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[#94A3B8] mt-0.5 flex flex-wrap items-center gap-2">
                        <span>
                          {isPresent && row.checkInTime
                            ? `In ${new Date(row.checkInTime).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}`
                            : isAbsent
                              ? 'Absent'
                              : '—'}
                        </span>
                        {isPresent && row.checkOutTime && (
                          <span className="text-[#6D4CD9]">
                            · Out{' '}
                            {new Date(row.checkOutTime).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Quick Check-out + Three-dot Row Action Menu */}
                  <div className="flex items-center gap-1.5 relative shrink-0">
                    {isPresent && !row.checkOutTime && canMarkAttendance && (
                      <button
                        type="button"
                        onClick={() => handleCheckOut(row.studentId)}
                        className="h-7 px-2.5 rounded-lg border border-[#A78BFA]/40 bg-[#A78BFA]/10 hover:bg-[#A78BFA]/20 text-[11px] font-semibold text-[#6D4CD9] inline-flex items-center gap-1 transition-colors"
                      >
                        <LogOut className="w-3 h-3" />
                        <span>Check out</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setActiveRowMenuId((id) =>
                          id === row.studentId ? null : row.studentId
                        )
                      }
                      className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#EEF3FE]"
                      aria-label={`Actions for ${row.fullName}`}
                    >
                      <MoreHorizontal className="w-4 h-4" />
                    </button>

                    {activeRowMenuId === row.studentId && (
                      <div className="absolute right-0 top-8 z-30 w-52 bg-white border border-[#E5ECF8] rounded-2xl shadow-lg py-1">
                        <button
                          type="button"
                          disabled={!canMarkAttendance}
                          onClick={() => handleMarkStatus(row.studentId, 'present')}
                          className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF] disabled:opacity-45"
                        >
                          Mark Present (Check-in)
                        </button>
                        {isPresent && !row.checkOutTime && (
                          <button
                            type="button"
                            disabled={!canMarkAttendance}
                            onClick={() => handleCheckOut(row.studentId)}
                            className="w-full px-3 py-1.5 text-left text-xs font-medium text-[#6D4CD9] hover:bg-[#F8FAFF] disabled:opacity-45"
                          >
                            Mark Check-out
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!canMarkAttendance}
                          onClick={() => handleMarkStatus(row.studentId, 'absent')}
                          className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF] disabled:opacity-45"
                        >
                          Mark Absent
                        </button>
                        <button
                          type="button"
                          disabled={!canMarkAttendance}
                          onClick={() => handleMarkStatus(row.studentId, 'not_checked_in', true)}
                          className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF] disabled:opacity-45"
                        >
                          Correct / Reset Attendance
                        </button>
                        <button
                          type="button"
                          disabled={!canManualVerify}
                          onClick={() => {
                            setActiveRowMenuId(null);
                            setManualIdStudent(row);
                            setShowScannerModal(true);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF] disabled:opacity-45"
                        >
                          Manual ID Card Verification
                        </button>
                        <div className="my-1 border-t border-[#EDF2FC]" />
                        <button
                          type="button"
                          onClick={() => {
                            setActiveRowMenuId(null);
                            setDetailStudentId(row.studentId);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF]"
                        >
                          View Student &amp; History
                        </button>
                        {row.qrToken && (
                          <button
                            type="button"
                            onClick={() => {
                              setActiveRowMenuId(null);
                              setQrStudentModal(row);
                            }}
                            className="w-full px-3 py-1.5 text-left text-xs text-[#263247] hover:bg-[#F8FAFF]"
                          >
                            View QR Pass
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Bottom Quick-Add & CSV Import Row */}
        {user.role === 'admin' && (
          <div className="px-4 py-3 border-t border-[#EDF2FC] flex flex-wrap items-center justify-between gap-2 bg-white rounded-b-2xl">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setAddPrefillName(quickAddName);
                setShowAddStudentModal(true);
              }}
              className="flex items-center gap-2.5 flex-1 min-w-[200px]"
            >
              <button
                type="submit"
                className="w-6 h-6 rounded-full border border-dashed border-[#CBD5E1] flex items-center justify-center text-[#94A3B8] hover:border-[#5B8DEF] hover:text-[#5B8DEF] shrink-0 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <input
                type="text"
                value={quickAddName}
                onChange={(e) => setQuickAddName(e.target.value)}
                placeholder="Type a name to add a student"
                className="flex-1 text-xs text-[#263247] placeholder:text-[#94A3B8] focus:outline-none"
              />
            </form>

            <button
              type="button"
              onClick={() => setShowCsvModal(true)}
              className="text-xs font-medium text-[#5B8DEF] hover:underline inline-flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import from CSV</span>
            </button>
          </div>
        )}
      </div>

      {/* Footer count line */}
      <div className="mt-2.5 px-1 flex items-center justify-between text-[11px] text-[#64748B]">
        <span className="tabular-nums">
          Showing {rows.length} of {counts.total} ·{' '}
          <span className="text-[#379E85] font-medium">Present {counts.checkedIn}</span> ·{' '}
          Not checked in {counts.notCheckedIn}
        </span>
        {user.role === 'admin' && (
          <button
            type="button"
            onClick={() => {
              setAddPrefillName('');
              setShowAddStudentModal(true);
            }}
            className="text-[#5B8DEF] font-medium hover:underline"
          >
            + Full student form
          </button>
        )}
      </div>

      {/* Modals */}
      {showScannerModal && (
        <PhotoVerificationModal
          attendanceDate={selectedDate}
          classStudents={rows}
          initialStudentForManual={manualIdStudent}
          canConfirmVerify={canManualVerify}
          canScanQr={canScanQr}
          onClose={() => {
            setShowScannerModal(false);
            setManualIdStudent(null);
          }}
          onCompleted={(feedback) => {
            if (feedback) {
              setSmsFeedback(feedback);
            }
            loadRegister();
            onRefreshClasses();
          }}
        />
      )}

      {showClassQrModal && (
        <QrPassModal
          title={`${activeClass.name} — Division ${activeDivision.name}`}
          subtitle={`Session QR · ${selectedDate}`}
          tokenValue={
            sessionQrToken || `dp_cls_${activeClass.id}_${activeDivision.id}_${selectedDate}`
          }
          onClose={() => setShowClassQrModal(false)}
        />
      )}

      {qrStudentModal && qrStudentModal.qrToken && (
        <QrPassModal
          title={qrStudentModal.fullName}
          subtitle={`Roll ${qrStudentModal.rollNumber} · ${activeClass.name} - ${activeDivision.name}`}
          tokenValue={qrStudentModal.qrToken}
          studentId={qrStudentModal.studentId}
          canManage={user.role === 'admin'}
          onClose={() => setQrStudentModal(null)}
          onPassChanged={() => loadRegister()}
        />
      )}

      {showAddStudentModal && (
        <StudentFormModal
          classes={classes}
          initialClassId={activeClass.id}
          initialDivisionId={activeDivision.id}
          initialName={addPrefillName}
          onClose={() => {
            setShowAddStudentModal(false);
            setQuickAddName('');
          }}
          onSaved={(credentials) => {
            loadRegister();
            onRefreshClasses();
            if (credentials) {
              setGeneratedCredentials(credentials);
            }
          }}
        />
      )}

      {generatedCredentials && (
        <StudentCredentialsModal
          credentials={generatedCredentials}
          onClose={() => setGeneratedCredentials(null)}
        />
      )}

      {detailStudentId !== null && (
        <StudentDetailModal
          studentId={detailStudentId}
          isAdmin={user.role === 'admin'}
          onClose={() => setDetailStudentId(null)}
          onUpdated={() => loadRegister()}
        />
      )}

      {showCsvModal && (
        <CsvImportModal
          classes={classes}
          defaultClassId={activeClass.id}
          defaultDivisionId={activeDivision.id}
          onClose={() => setShowCsvModal(false)}
          onImported={() => {
            loadRegister();
            onRefreshClasses();
          }}
        />
      )}
    </div>
  );
};
