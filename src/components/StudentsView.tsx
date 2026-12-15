import React, { useCallback, useEffect, useState } from 'react';
import {
  Download,
  Edit2,
  Eye,
  GraduationCap,
  Plus,
  QrCode,
  Search,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { downloadCsv } from '../lib/exportUtils.ts';
import type { AuthUser, ClassItem, StudentItem } from '../types.ts';
import { CsvImportModal } from './CsvImportModal.tsx';
import { QrPassModal } from './QrPassModal.tsx';
import { StudentDetailModal } from './StudentDetailModal.tsx';
import { StudentFormModal } from './StudentFormModal.tsx';

interface StudentsViewProps {
  user: AuthUser;
  classes: ClassItem[];
  onRefreshClasses: () => void;
}

export const StudentsView: React.FC<StudentsViewProps> = ({
  user,
  classes,
  onRefreshClasses,
}) => {
  const isAdmin = user.role === 'admin';
  const [students, setStudents] = useState<StudentItem[]>([]);
  const [search, setSearch] = useState('');
  const [classIdFilter, setClassIdFilter] = useState('');
  const [divisionIdFilter, setDivisionIdFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [sortBy, setSortBy] = useState<'roll' | 'name'>('roll');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editStudent, setEditStudent] = useState<StudentItem | null>(null);
  const [detailStudentId, setDetailStudentId] = useState<number | null>(null);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [qrStudent, setQrStudent] = useState<{
    student: StudentItem;
    tokenValue: string;
    status: string;
  } | null>(null);

  const selectedClassObj = classes.find((c) => String(c.id) === classIdFilter);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (classIdFilter) params.set('classId', classIdFilter);
      if (divisionIdFilter) params.set('divisionId', divisionIdFilter);
      if (search) params.set('search', search);
      params.set('status', statusFilter);
      params.set('sort', sortBy);

      const res = await apiRequest<{ students: StudentItem[] }>(
        `/api/students?${params.toString()}`
      );
      setStudents(res.students);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load students');
    } finally {
      setLoading(false);
    }
  }, [classIdFilter, divisionIdFilter, search, statusFilter, sortBy]);

  useEffect(() => {
    loadStudents();
  }, [loadStudents]);

  const handleOpenQr = async (stu: StudentItem) => {
    try {
      const res = await apiRequest<{ qrPass: { tokenValue: string; status: string } | null }>(
        `/api/students/${stu.id}/qr-pass`
      );
      if (res.qrPass) {
        setQrStudent({
          student: stu,
          tokenValue: res.qrPass.tokenValue,
          status: res.qrPass.status,
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to open QR pass');
    }
  };

  const handleDelete = async (stu: StudentItem) => {
    try {
      await apiRequest(`/api/students/${stu.id}`, { method: 'DELETE' });
      await loadStudents();
      onRefreshClasses();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete student');
    }
  };

  const handleExport = () => {
    downloadCsv(
      'datapilot_students.csv',
      [
        'Student ID',
        'Admission Number',
        'Full Name',
        'Roll Number',
        'Class',
        'Section',
        'Gender',
        'Date of Birth',
        'Blood Group',
        'Admission Date',
        'Father Name',
        'Mother Name',
        'Parent/Guardian Name',
        'Parent Mobile',
        'WhatsApp Number',
        'Alternate Mobile',
        'Emergency Contact',
        'Email',
        'Address',
        'City',
        'State',
        'PIN Code',
        'Status',
        'Photo Registered',
      ],
      students.map((s) => [
        s.studentCode,
        s.admissionNumber,
        s.fullName,
        s.rollNumber,
        s.className,
        s.divisionName,
        s.gender || '',
        s.dateOfBirth || '',
        s.bloodGroup || '',
        s.admissionDate || '',
        s.fatherName || '',
        s.motherName || '',
        s.guardianName || '',
        s.guardianContact || '',
        s.whatsappNumber || '',
        s.alternateMobile || '',
        s.emergencyContact || '',
        s.email || '',
        s.address || '',
        s.city || '',
        s.state || '',
        s.pinCode || '',
        s.isActive ? 'Active' : 'Inactive',
        s.hasPhoto ? 'Yes' : 'No',
      ])
    );
  };

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center shrink-0">
            <GraduationCap className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">Students</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              {isAdmin
                ? 'Student directory, profile photos, parent contact records, QR passes, and CSV import/export.'
                : 'Students enrolled in your assigned classes and sections.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 text-[#55BFA5]" />
            <span>Export CSV</span>
          </button>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setShowCsvModal(true)}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Import CSV</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditStudent(null);
                  setShowForm(true);
                }}
                className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Register Student</span>
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, roll no., student ID, admission no., or parent..."
            className="w-full h-9 pl-8 pr-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
          />
        </div>

        <select
          value={classIdFilter}
          onChange={(e) => {
            setClassIdFilter(e.target.value);
            setDivisionIdFilter('');
          }}
          className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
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
            value={divisionIdFilter}
            onChange={(e) => setDivisionIdFilter(e.target.value)}
            className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
          >
            <option value="">All Sections</option>
            {selectedClassObj.divisions.map((d) => (
              <option key={d.id} value={d.id}>
                Section {d.name}
              </option>
            ))}
          </select>
        )}

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'active' | 'inactive' | 'all')}
          className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
        >
          <option value="active">Active Students</option>
          <option value="inactive">Inactive Students</option>
          <option value="all">All Statuses</option>
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as 'roll' | 'name')}
          className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
        >
          <option value="roll">Sort by Class &amp; Roll</option>
          <option value="name">Sort by Name</option>
        </select>
      </div>

      {/* Students Table */}
      <div className="dp-card overflow-hidden">
        {loading && students.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#94A3B8]">Loading students...</div>
        ) : students.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#64748B]">
            {isAdmin
              ? 'No students found for the selected filters. Register a student or import from CSV.'
              : 'No students found in your assigned classes.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Student</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Roll &amp; Admission</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Class &amp; Section</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Parent &amp; WhatsApp</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Status</th>
                  <th className="text-left px-4 py-2.5 font-semibold">QR Pass</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5FF]">
                {students.map((stu) => (
                  <tr key={stu.id} className="hover:bg-[#F8FAFF]/70 transition-colors">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3 min-w-[200px]">
                        <button
                          type="button"
                          onClick={() => setDetailStudentId(stu.id)}
                          className="w-10 h-10 rounded-full border border-[#DCE5F5] bg-[#EEF3FE] overflow-hidden flex items-center justify-center shrink-0"
                          title={`View ${stu.fullName}`}
                        >
                          {stu.photoPreview ? (
                            <img
                              src={stu.photoPreview}
                              alt={stu.fullName}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <User className="w-4 h-4 text-[#5B8DEF]" />
                          )}
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => setDetailStudentId(stu.id)}
                            className="font-semibold text-[#263247] hover:text-[#5B8DEF] hover:underline text-left block truncate"
                          >
                            {stu.fullName}
                          </button>
                          <div className="text-[11px] font-mono text-[#64748B] truncate">
                            {stu.studentCode}
                            {stu.gender ? ` · ${stu.gender}` : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-mono font-semibold text-[#263247]">
                        Roll {stu.rollNumber}
                      </div>
                      <div className="text-[11px] font-mono text-[#64748B]">
                        {stu.admissionNumber || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-[#263247] whitespace-nowrap">
                      <span className="font-medium">{stu.className}</span>
                      <span className="text-[#64748B]"> · Section {stu.divisionName}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="text-[#263247] font-medium truncate max-w-[180px]">
                        {stu.guardianName || stu.fatherName || '—'}
                      </div>
                      <div className="text-[11px] font-mono text-[#64748B]">
                        {stu.guardianContact ? (
                          <span>{stu.guardianContact}</span>
                        ) : (
                          <span className="text-[#9F7A14] font-sans">Missing mobile</span>
                        )}
                      </div>
                      {stu.whatsappNumber && stu.whatsappNumber !== stu.guardianContact && (
                        <div className="text-[10.5px] font-mono text-[#379E85]">
                          WA: {stu.whatsappNumber}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                          stu.isActive
                            ? 'bg-[#55BFA5]/15 text-[#2F846F]'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {stu.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 capitalize font-mono text-[#64748B]">
                      {stu.qrPassStatus}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDetailStudentId(stu.id)}
                          title="View full profile"
                          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#263247] hover:bg-[#EEF3FE]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenQr(stu)}
                          title="View QR Pass"
                          className="p-1.5 rounded-lg text-[#5B8DEF] hover:bg-[#5B8DEF]/10"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditStudent(stu);
                                setShowForm(true);
                              }}
                              title="Edit student"
                              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#5B8DEF] hover:bg-[#5B8DEF]/10"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(stu)}
                              title="Delete student"
                              className="p-1.5 rounded-lg text-[#94A3B8] hover:text-[#D64B4B] hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!loading && students.length > 0 && (
        <div className="text-[11px] text-[#64748B] px-1 tabular-nums">
          Showing {students.length} student record{students.length === 1 ? '' : 's'}.
        </div>
      )}

      {showForm && (
        <StudentFormModal
          classes={classes}
          editStudent={editStudent}
          onClose={() => setShowForm(false)}
          onSaved={() => {
            loadStudents();
            onRefreshClasses();
          }}
        />
      )}

      {detailStudentId !== null && (
        <StudentDetailModal
          studentId={detailStudentId}
          isAdmin={isAdmin}
          onClose={() => setDetailStudentId(null)}
          onUpdated={() => {
            loadStudents();
            onRefreshClasses();
          }}
          onEdit={(stuId) => {
            const found = students.find((item) => item.id === stuId);
            if (found) {
              setDetailStudentId(null);
              setEditStudent(found);
              setShowForm(true);
            }
          }}
        />
      )}

      {showCsvModal && (
        <CsvImportModal
          classes={classes}
          onClose={() => setShowCsvModal(false)}
          onImported={() => {
            loadStudents();
            onRefreshClasses();
          }}
        />
      )}

      {qrStudent && (
        <QrPassModal
          title={qrStudent.student.fullName}
          subtitle={`Roll ${qrStudent.student.rollNumber} · ${qrStudent.student.className} - Section ${qrStudent.student.divisionName}`}
          tokenValue={qrStudent.tokenValue}
          status={qrStudent.status}
          studentId={qrStudent.student.id}
          canManage={isAdmin}
          onClose={() => setQrStudent(null)}
          onPassChanged={() => loadStudents()}
        />
      )}
    </div>
  );
};
