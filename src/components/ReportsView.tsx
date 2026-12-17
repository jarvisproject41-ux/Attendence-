import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download, FileText } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest } from '../lib/api.ts';
import { brandFileSlug, useBranding } from '../lib/branding.tsx';
import { downloadAttendancePdf, downloadCsv } from '../lib/exportUtils.ts';
import type { ClassItem, StudentItem, TeacherItem } from '../types.ts';

interface ReportsViewProps {
  classes: ClassItem[];
  teachers: TeacherItem[];
}

interface ReportData {
  range: { startDate: string; endDate: string; reportType: string };
  metrics: {
    totalEnrolled: number;
    presentCount: number;
    absentCount: number;
    notCheckedInCount: number;
    attendancePercentage: number;
    photoConfirmedCount: number;
    manualVerificationCount: number;
    rejectedVerificationCount: number;
  };
  dailyTrend: Array<{ date: string; present: number; absent: number; rejected: number }>;
  classBreakdown: Array<{
    className: string;
    divisionName: string;
    enrolled: number;
    present: number;
    absent: number;
  }>;
  teacherActivity: Array<{
    teacherName: string;
    teacherCode: string;
    confirmed: number;
    manualId: number;
    rejected: number;
  }>;
  rows: Array<{
    studentId: number;
    studentName: string;
    rollNumber: string;
    className: string;
    divisionName: string;
    attendanceDate: string;
    status: string;
    checkInTime: string | null;
    verificationMethod: string;
    verificationStatus: string;
  }>;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ classes, teachers }) => {
  const { branding } = useBranding();
  const today = new Date().toISOString().slice(0, 10);
  const [reportType, setReportType] = useState<'daily' | 'weekly' | 'monthly' | 'range'>('daily');
  const [date, setDate] = useState(today);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [classId, setClassId] = useState('');
  const [divisionId, setDivisionId] = useState('');
  const [studentId, setStudentId] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [studentsList, setStudentsList] = useState<StudentItem[]>([]);

  const [report, setReport] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedClassObj = classes.find((c) => String(c.id) === classId);

  useEffect(() => {
    apiRequest<{ students: StudentItem[] }>('/api/students')
      .then((res) => setStudentsList(res.students))
      .catch(() => {
        // ignore
      });
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ reportType, date });
      if (reportType === 'range') {
        params.set('startDate', startDate);
        params.set('endDate', endDate);
      }
      if (classId) params.set('classId', classId);
      if (divisionId) params.set('divisionId', divisionId);
      if (studentId) params.set('studentId', studentId);
      if (teacherId) params.set('teacherId', teacherId);

      const res = await apiRequest<ReportData>(`/api/reports/summary?${params.toString()}`);
      setReport(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }, [reportType, date, startDate, endDate, classId, divisionId, studentId, teacherId]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExportCsv = async () => {
    if (!report) return;
    downloadCsv(
      `${brandFileSlug(branding.websiteName)}_report_${report.range.reportType}_${report.range.startDate}.csv`,
      [
        'Date',
        'Student Name',
        'Roll Number',
        'Class',
        'Division',
        'Status',
        'Check-in Time',
        'Verification Method',
        'Verification Status',
      ],
      report.rows.map((r) => [
        r.attendanceDate,
        r.studentName,
        r.rollNumber,
        r.className,
        r.divisionName,
        r.status,
        r.checkInTime ? new Date(r.checkInTime).toLocaleTimeString() : '—',
        r.verificationMethod,
        r.verificationStatus,
      ])
    );
    await apiRequest('/api/reports/export-log', {
      method: 'POST',
      body: JSON.stringify({
        reportType: report.range.reportType,
        title: `Attendance Report (${report.range.startDate} to ${report.range.endDate})`,
        format: 'csv',
      }),
    }).catch(() => {});
  };

  const handleExportPdf = async () => {
    if (!report) return;
    downloadAttendancePdf({
      title: `${branding.websiteName} Attendance Report`,
      subtitle: `${report.range.reportType.toUpperCase()} · ${report.range.startDate} to ${report.range.endDate}`,
      metrics: [
        { label: 'Enrolled', value: report.metrics.totalEnrolled },
        { label: 'Present', value: report.metrics.presentCount },
        { label: 'Absent', value: report.metrics.absentCount },
        { label: 'Attendance %', value: `${report.metrics.attendancePercentage}%` },
        { label: 'Rejected', value: report.metrics.rejectedVerificationCount },
      ],
      headers: ['Date', 'Student', 'Roll', 'Class', 'Status', 'Method'],
      rows: report.rows.map((r) => [
        r.attendanceDate,
        r.studentName,
        r.rollNumber,
        `${r.className} ${r.divisionName}`,
        r.status,
        r.verificationMethod.replace(/_/g, ' '),
      ]),
      filename: `${brandFileSlug(branding.websiteName)}_report_${report.range.reportType}_${report.range.startDate}.pdf`,
    });
    await apiRequest('/api/reports/export-log', {
      method: 'POST',
      body: JSON.stringify({
        reportType: report.range.reportType,
        title: `Attendance Report (${report.range.startDate} to ${report.range.endDate})`,
        format: 'pdf',
      }),
    }).catch(() => {});
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#FFB86B]/20 text-[#A96012] flex items-center justify-center shrink-0">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">
              Reports &amp; Analytics
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Calculated directly from verified attendance, photo verification, and manual ID records.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!report}
            onClick={handleExportCsv}
            className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#55BFA5]" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            disabled={!report}
            onClick={handleExportPdf}
            className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="dp-card p-3.5 flex flex-wrap items-center gap-2.5">
        <select
          value={reportType}
          onChange={(e) => setReportType(e.target.value as 'daily' | 'weekly' | 'monthly' | 'range')}
          className="h-9 px-3 text-xs font-medium border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
        >
          <option value="daily">Daily Report</option>
          <option value="weekly">Weekly Report (7 Days)</option>
          <option value="monthly">Monthly Report</option>
          <option value="range">Custom Date Range</option>
        </select>

        {reportType !== 'range' ? (
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-9 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white"
          />
        ) : (
          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="h-9 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white"
            />
            <span className="text-xs text-[#64748B]">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-9 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white"
            />
          </div>
        )}

        <select
          value={classId}
          onChange={(e) => {
            setClassId(e.target.value);
            setDivisionId('');
          }}
          className="h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
        >
          <option value="">All Classes</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        {selectedClassObj && (
          <select
            value={divisionId}
            onChange={(e) => setDivisionId(e.target.value)}
            className="h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
          >
            <option value="">All Divisions</option>
            {selectedClassObj.divisions.map((d) => (
              <option key={d.id} value={d.id}>
                Div {d.name}
              </option>
            ))}
          </select>
        )}

        <select
          value={studentId}
          onChange={(e) => setStudentId(e.target.value)}
          className="h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white max-w-[160px] text-[#263247]"
        >
          <option value="">All Students</option>
          {studentsList.map((s) => (
            <option key={s.id} value={s.id}>
              {s.fullName} ({s.rollNumber})
            </option>
          ))}
        </select>

        <select
          value={teacherId}
          onChange={(e) => setTeacherId(e.target.value)}
          className="h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white max-w-[160px] text-[#263247]"
        >
          <option value="">All Teachers</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.fullName}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading && !report && (
        <div className="py-12 text-center text-xs text-[#94A3B8]">Calculating report...</div>
      )}

      {report && (
        <>
          {/* Compact Tabular Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {[
              { label: 'Total Enrolled', val: report.metrics.totalEnrolled, color: 'text-[#263247]' },
              { label: 'Present', val: report.metrics.presentCount, color: 'text-[#379E85]' },
              { label: 'Absent', val: report.metrics.absentCount, color: 'text-[#D64B4B]' },
              {
                label: 'Not Checked In',
                val: report.metrics.notCheckedInCount,
                color: 'text-[#9F7A14]',
              },
              {
                label: 'Attendance %',
                val: `${report.metrics.attendancePercentage}%`,
                color: 'text-[#5B8DEF]',
              },
              {
                label: 'Manual ID Verify',
                val: report.metrics.manualVerificationCount,
                color: 'text-[#7C5CE6]',
              },
              {
                label: 'Rejected Verify',
                val: report.metrics.rejectedVerificationCount,
                color: 'text-[#D64B4B]',
              },
            ].map((stat) => (
              <div key={stat.label} className="dp-card p-3.5">
                <div className="text-[11px] font-medium text-[#64748B]">{stat.label}</div>
                <div className={`text-lg font-bold font-mono mt-1 tabular-nums ${stat.color}`}>
                  {stat.val}
                </div>
              </div>
            ))}
          </div>

          {/* Real Trend Chart + Class Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="dp-card p-4 sm:p-5">
              <h2 className="font-display text-xs font-bold text-[#263247] mb-3">
                Attendance Trend ({report.range.startDate} to {report.range.endDate})
              </h2>
              {report.dailyTrend.length === 0 ? (
                <div className="h-48 flex items-center justify-center text-xs text-[#94A3B8]">
                  No attendance activity recorded for this range.
                </div>
              ) : (
                <div className="h-48">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={report.dailyTrend}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#EDF2FC" />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#64748B' }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: '#64748B' }} />
                      <Tooltip />
                      <Bar dataKey="present" name="Present" fill="#55BFA5" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="absent" name="Absent" fill="#EF6B6B" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="dp-card p-4 sm:p-5">
              <h2 className="font-display text-xs font-bold text-[#263247] mb-3">
                Class &amp; Division Summary
              </h2>
              {report.classBreakdown.length === 0 ? (
                <div className="text-xs text-[#94A3B8] py-8 text-center">No class data.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-b border-[#E5ECF8] text-[#64748B]">
                      <tr>
                        <th className="text-left py-2 font-semibold">Class</th>
                        <th className="text-right py-2 font-semibold">Enrolled</th>
                        <th className="text-right py-2 font-semibold">Present</th>
                        <th className="text-right py-2 font-semibold">Absent</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5FF] font-mono">
                      {report.classBreakdown.map((c, idx) => (
                        <tr key={idx}>
                          <td className="py-2 font-sans font-medium text-[#263247]">
                            {c.className} - {c.divisionName}
                          </td>
                          <td className="py-2 text-right text-[#263247]">{c.enrolled}</td>
                          <td className="py-2 text-right text-[#379E85]">{c.present}</td>
                          <td className="py-2 text-right text-[#D64B4B]">{c.absent}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Teacher Activity */}
          {report.teacherActivity.length > 0 && (
            <div className="dp-card p-4 sm:p-5">
              <h2 className="font-display text-xs font-bold text-[#263247] mb-3">
                Teacher Attendance Verification Activity
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="border-b border-[#E5ECF8] text-[#64748B]">
                    <tr>
                      <th className="text-left py-2 font-semibold">Teacher</th>
                      <th className="text-right py-2 font-semibold">Confirmed Present</th>
                      <th className="text-right py-2 font-semibold">Manual ID Verifications</th>
                      <th className="text-right py-2 font-semibold">Rejected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5FF]">
                    {report.teacherActivity.map((t, i) => (
                      <tr key={i}>
                        <td className="py-2 font-semibold text-[#263247]">
                          {t.teacherName}{' '}
                          <span className="font-mono text-[#64748B] font-normal">
                            {t.teacherCode}
                          </span>
                        </td>
                        <td className="py-2 text-right font-mono text-[#379E85]">{t.confirmed}</td>
                        <td className="py-2 text-right font-mono text-[#5B8DEF]">{t.manualId}</td>
                        <td className="py-2 text-right font-mono text-[#D64B4B]">{t.rejected}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Detailed Records Table */}
          <div className="dp-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EDF2FC] text-xs font-bold text-[#263247]">
              Detailed Records ({report.rows.length})
            </div>
            {report.rows.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#94A3B8]">
                No records found for selected filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                    <tr>
                      <th className="text-left px-4 py-2 font-semibold">Date</th>
                      <th className="text-left px-4 py-2 font-semibold">Student</th>
                      <th className="text-left px-4 py-2 font-semibold">Roll</th>
                      <th className="text-left px-4 py-2 font-semibold">Class</th>
                      <th className="text-left px-4 py-2 font-semibold">Status</th>
                      <th className="text-left px-4 py-2 font-semibold">Verification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1F5FF]">
                    {report.rows.map((r, i) => (
                      <tr key={i} className="hover:bg-[#F8FAFF]/60">
                        <td className="px-4 py-2 font-mono text-[#64748B]">{r.attendanceDate}</td>
                        <td className="px-4 py-2 font-semibold text-[#263247]">
                          {r.studentName}
                        </td>
                        <td className="px-4 py-2 font-mono text-[#263247]">{r.rollNumber}</td>
                        <td className="px-4 py-2 text-[#263247]">
                          {r.className} - {r.divisionName}
                        </td>
                        <td className="px-4 py-2 capitalize">
                          <span
                            className={
                              r.status === 'present'
                                ? 'text-[#379E85] font-medium'
                                : r.status === 'absent'
                                  ? 'text-[#D64B4B] font-medium'
                                  : 'text-[#64748B]'
                            }
                          >
                            {r.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-[#64748B]">
                          {r.verificationMethod.replace(/_/g, ' ')} ({r.verificationStatus})
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
