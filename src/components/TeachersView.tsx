import React, { useState } from 'react';
import {
  CheckCircle2,
  Edit2,
  KeyRound,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  AuthUser,
  ClassItem,
  GeneratedTeacherCredentials,
  TeacherItem,
} from '../types.ts';
import { TeacherCredentialsModal } from './TeacherCredentialsModal.tsx';

interface TeachersViewProps {
  user: AuthUser;
  teachers: TeacherItem[];
  classes: ClassItem[];
  onRefresh: () => void;
  onOpenClassRegister: (classId: number, divisionId: number) => void;
}

export const TeachersView: React.FC<TeachersViewProps> = ({
  user,
  teachers,
  classes,
  onRefresh,
  onOpenClassRegister,
}) => {
  const isAdmin = user.role === 'admin';
  const isSuperAdmin = user.role === 'admin' && Boolean(user.isSuperAdmin);

  // Add / Edit Teacher Modal state
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingTeacher, setEditingTeacher] = useState<TeacherItem | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [teacherCode, setTeacherCode] = useState('');
  const [subjectsText, setSubjectsText] = useState('');
  const [canMarkAttendance, setCanMarkAttendance] = useState(true);
  const [canScanQr, setCanScanQr] = useState(true);
  const [canManualVerify, setCanManualVerify] = useState(true);

  // Assign Class Modal state
  const [assignTeacher, setAssignTeacher] = useState<TeacherItem | null>(null);
  const [assignClassId, setAssignClassId] = useState<number>(classes[0]?.id || 0);
  const selectedCls = classes.find((c) => c.id === assignClassId) || classes[0];
  const [assignDivId, setAssignDivId] = useState<string>('');
  const [assignSubject, setAssignSubject] = useState('');
  const [isClassTeacher, setIsClassTeacher] = useState(false);

  // Delete Confirmation Modal state
  const [deleteTarget, setDeleteTarget] = useState<TeacherItem | null>(null);

  const [generatedCredentials, setGeneratedCredentials] =
    useState<GeneratedTeacherCredentials | null>(null);
  const [accountBusyId, setAccountBusyId] = useState<number | null>(null);
  const [confirmResetId, setConfirmResetId] = useState<number | null>(null);
  const [resetResult, setResetResult] = useState<{ email: string; code: string } | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const openAddModal = () => {
    setEditingTeacher(null);
    setFullName('');
    setEmail('');
    setPhone('');
    setTeacherCode('');
    setSubjectsText('');
    setCanMarkAttendance(true);
    setCanScanQr(true);
    setCanManualVerify(true);
    setModalError(null);
    setError(null);
    setShowFormModal(true);
  };

  const openEditModal = (t: TeacherItem) => {
    setEditingTeacher(t);
    setFullName(t.fullName);
    setEmail(t.email);
    setPhone(t.phone || '');
    setTeacherCode(t.teacherCode);
    setSubjectsText(t.subjectsList.join(', '));
    setCanMarkAttendance(t.canMarkAttendance);
    setCanScanQr(t.canScanQr);
    setCanManualVerify(t.canManualVerify);
    setModalError(null);
    setError(null);
    setShowFormModal(true);
  };

  const handleSaveTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setModalError(null);
    setSuccessMsg(null);
    try {
      const subjectsList = subjectsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      if (editingTeacher) {
        await apiRequest(`/api/teachers/${editingTeacher.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            phone: phone.trim(),
            teacherCode: teacherCode.trim(),
            subjectsList,
            canMarkAttendance,
            canScanQr,
            canManualVerify,
          }),
        });
        setSuccessMsg(`Updated teacher profile for ${fullName.trim()}.`);
      } else {
        const res = await apiRequest<{
          teacher: TeacherItem;
          credentials?: GeneratedTeacherCredentials;
        }>('/api/teachers', {
          method: 'POST',
          body: JSON.stringify({
            fullName: fullName.trim(),
            email: email.trim(),
            phone: phone.trim(),
            ...(teacherCode.trim() ? { teacherCode: teacherCode.trim() } : {}),
            subjectsList,
            canMarkAttendance,
            canScanQr,
            canManualVerify,
          }),
        });
        setSuccessMsg(`Added teacher ${fullName.trim()} and created their login account.`);
        if (res.credentials) {
          setGeneratedCredentials(res.credentials);
        }
      }
      setShowFormModal(false);
      onRefresh();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to save teacher');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTeacher || !assignClassId) return;
    setBusy(true);
    setModalError(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/api/teachers/${assignTeacher.id}/assignments`, {
        method: 'POST',
        body: JSON.stringify({
          classId: assignClassId,
          divisionId: assignDivId ? Number(assignDivId) : null,
          subjectName: assignSubject.trim(),
          isClassTeacher,
        }),
      });
      setSuccessMsg(`Assigned ${assignTeacher.fullName} to class.`);
      setAssignTeacher(null);
      setAssignSubject('');
      setAssignDivId('');
      setIsClassTeacher(false);
      onRefresh();
    } catch (err: unknown) {
      setModalError(err instanceof Error ? err.message : 'Failed to assign class');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveAssignment = async (assignmentId: number) => {
    setError(null);
    try {
      await apiRequest(`/api/teachers/assignments/${assignmentId}`, { method: 'DELETE' });
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove assignment');
    }
  };

  const handleToggleActive = async (teacher: TeacherItem) => {
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/api/teachers/${teacher.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !teacher.isActive }),
      });
      setSuccessMsg(
        `${teacher.fullName} has been ${teacher.isActive ? 'deactivated' : 'activated'}.`
      );
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update teacher status');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/teachers/${deleteTarget.id}`, { method: 'DELETE' });
      setSuccessMsg(`Removed teacher ${deleteTarget.fullName}.`);
      setDeleteTarget(null);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete teacher');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLoginAccount = async (teacher: TeacherItem) => {
    setAccountBusyId(teacher.id);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ credentials?: GeneratedTeacherCredentials }>(
        `/api/teachers/${teacher.id}/account`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      setSuccessMsg(`Created login account for ${teacher.fullName}.`);
      if (res.credentials) {
        setGeneratedCredentials(res.credentials);
      }
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create teacher login account');
    } finally {
      setAccountBusyId(null);
    }
  };

  const handleResetPassword = async (teacher: TeacherItem) => {
    setAccountBusyId(teacher.id);
    setConfirmResetId(null);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<{ credentials?: GeneratedTeacherCredentials }>(
        `/api/teachers/${teacher.id}/account/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      );
      setSuccessMsg(`Generated a new login password for ${teacher.fullName}.`);
      if (res.credentials) {
        setGeneratedCredentials(res.credentials);
      }
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset teacher password');
    } finally {
      setAccountBusyId(null);
    }
  };

  const handleIssueResetCode = async (teacherEmail: string) => {
    setError(null);
    try {
      const res = await apiRequest<{ resetCode: string }>('/api/auth/password-reset/admin-issue', {
        method: 'POST',
        body: JSON.stringify({ email: teacherEmail }),
      });
      setResetResult({ email: teacherEmail, code: res.resetCode });
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not issue reset code (teacher may not have registered an account yet)'
      );
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#5B8DEF]/14 text-[#5B8DEF] flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">
              {isAdmin ? 'Teachers' : 'My Teacher Profile & Assignments'}
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              {isAdmin
                ? 'Add, edit, deactivate, or assign teachers to specific classes and divisions.'
                : 'View your assigned classes, subjects, and attendance permissions.'}
            </p>
          </div>
        </div>

        {isSuperAdmin && (
          <button
            type="button"
            onClick={openAddModal}
            className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Teacher</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-xl bg-[#55BFA5]/12 border border-[#55BFA5]/35 text-xs text-[#265E51] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#55BFA5] shrink-0" />
            <span>{successMsg}</span>
          </span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-[#265E51] hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {resetResult && (
        <div className="p-3 rounded-xl bg-[#55BFA5]/12 border border-[#55BFA5]/35 text-xs text-[#263247] flex items-center justify-between gap-2">
          <span>
            One-time password reset code for <strong>{resetResult.email}</strong>:{' '}
            <code className="font-mono font-bold px-2 py-0.5 bg-white rounded-md border border-[#55BFA5]/40">
              {resetResult.code}
            </code>{' '}
            (valid 30 minutes)
          </span>
          <button
            type="button"
            onClick={() => setResetResult(null)}
            className="text-[#379E85] font-medium hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {teachers.length === 0 ? (
        <div className="dp-card p-10 text-center text-xs text-[#64748B]">
          No teacher records found.
        </div>
      ) : (
        <div className="space-y-3">
          {teachers.map((t) => (
            <div
              key={t.id}
              className={`dp-card p-4 sm:p-5 transition-colors ${
                t.isActive ? '' : 'opacity-75 bg-[#F8FAFF]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-base font-bold text-[#263247]">
                      {t.fullName}
                    </h2>
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-[#5B8DEF]/10 text-[#4373D6]">
                      {t.teacherCode}
                    </span>
                    <span
                      className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                        t.isActive
                          ? 'bg-[#55BFA5]/15 text-[#2F846F]'
                          : 'bg-red-50 text-red-600'
                      }`}
                    >
                      {t.isActive ? 'Active' : 'Inactive'}
                    </span>
                    {isAdmin && (
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                          t.accountStatus === 'active'
                            ? 'bg-[#5B8DEF]/12 text-[#2E5EC4]'
                            : t.accountStatus === 'deactivated'
                              ? 'bg-[#EF6B6B]/12 text-[#B83232]'
                              : 'bg-slate-100 text-[#64748B]'
                        }`}
                      >
                        {t.accountStatus === 'active'
                          ? 'Login: Active'
                          : t.accountStatus === 'deactivated'
                            ? 'Login: Disabled'
                            : 'No Login'}
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-[#64748B] mt-1">
                    {t.email} {t.phone ? `· ${t.phone}` : ''}
                  </div>

                  {t.subjectsList.length > 0 && (
                    <div className="text-xs text-[#263247] mt-1.5">
                      <span className="text-[#64748B]">Subjects:</span>{' '}
                      {t.subjectsList.join(', ')}
                    </div>
                  )}

                  <div className="text-[11px] text-[#64748B] mt-1.5 flex items-center gap-1.5 flex-wrap">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#55BFA5]" />
                    <span>
                      {[
                        t.canMarkAttendance && 'Mark Attendance',
                        t.canScanQr && 'Scan QR',
                        t.canManualVerify && 'Photo/Manual Verification',
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Read-only access'}
                    </span>
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(t)}
                      className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1"
                    >
                      <Edit2 className="w-3.5 h-3.5 text-[#5B8DEF]" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      disabled={classes.length === 0}
                      onClick={() => {
                        setAssignTeacher(t);
                        setAssignClassId(classes[0]?.id || 0);
                        setAssignDivId('');
                        setAssignSubject('');
                        setIsClassTeacher(false);
                        setModalError(null);
                      }}
                      className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <UserPlus className="w-3.5 h-3.5 text-[#A78BFA]" />
                      <span>Assign Class</span>
                    </button>
                    {isSuperAdmin && (t.accountStatus === 'active' || t.accountStatus === 'deactivated' ? (
                      <>
                        {confirmResetId === t.id ? (
                          <div className="h-8 px-2 rounded-lg border border-[#DCE5F5] bg-[#F8FAFF] inline-flex items-center gap-1.5 text-[11px]">
                            <span className="text-[#263247] font-medium">Reset password?</span>
                            <button
                              type="button"
                              disabled={accountBusyId === t.id}
                              onClick={() => handleResetPassword(t)}
                              className="px-1.5 py-0.5 rounded bg-[#5B8DEF] text-white font-semibold hover:bg-[#4A7CE0] disabled:opacity-50"
                            >
                              Yes
                            </button>
                            <button
                              type="button"
                              disabled={accountBusyId === t.id}
                              onClick={() => setConfirmResetId(null)}
                              className="px-1.5 py-0.5 rounded border border-[#DCE5F5] bg-white text-[#64748B] hover:text-[#263247]"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={accountBusyId === t.id}
                            onClick={() => setConfirmResetId(t.id)}
                            title="Generate a new random login password"
                            className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs text-[#263247] inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#55BFA5]" />
                            <span>Reset Password</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleIssueResetCode(t.loginEmail || t.email)}
                          title="Issue password reset code"
                          className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs text-[#263247] inline-flex items-center gap-1"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-[#FFB86B]" />
                          <span>Reset Code</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={accountBusyId === t.id}
                        onClick={() => handleCreateLoginAccount(t)}
                        title="Create teacher login account with auto-generated password"
                        className="h-8 px-2.5 rounded-lg border border-[#5B8DEF]/40 bg-[#5B8DEF]/10 hover:bg-[#5B8DEF]/18 text-xs font-medium text-[#2E5EC4] inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{accountBusyId === t.id ? 'Creating...' : 'Create Login'}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => handleToggleActive(t)}
                      className={`h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors ${
                        t.isActive
                          ? 'border-[#F4CE62] bg-[#F4CE62]/15 text-[#7A5B09] hover:bg-[#F4CE62]/25'
                          : 'border-[#55BFA5] bg-[#55BFA5]/15 text-[#2F846F] hover:bg-[#55BFA5]/25'
                      }`}
                    >
                      {t.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(t)}
                        className="p-1.5 rounded-lg text-[#94A3B8] hover:text-red-600 hover:bg-red-50"
                        title="Delete teacher"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Assigned Classes */}
              <div className="mt-3.5 pt-3 border-t border-[#EDF2FC]">
                <div className="text-[11px] font-medium text-[#64748B] mb-2">
                  Assigned Classes &amp; Divisions
                </div>
                {t.assignments.length === 0 ? (
                  <p className="text-xs text-[#94A3B8]">No classes assigned yet.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {t.assignments.map((a) => (
                      <div
                        key={a.id}
                        className="px-2.5 py-1.5 rounded-xl border border-[#DCE5F5] bg-[#F8FAFF] text-xs flex items-center gap-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const cls = classes.find((c) => c.id === a.classId);
                            const divId = a.divisionId || cls?.divisions[0]?.id;
                            if (divId) onOpenClassRegister(a.classId, divId);
                          }}
                          className="font-semibold text-[#263247] hover:text-[#5B8DEF]"
                        >
                          {a.className}
                          {a.divisionName ? ` - Div ${a.divisionName}` : ' (All Divisions)'}
                        </button>
                        {a.subjectName && (
                          <span className="text-[#64748B]">· {a.subjectName}</span>
                        )}
                        {a.isClassTeacher && (
                          <span className="text-[10.5px] font-medium text-[#A96012] bg-[#FFB86B]/20 px-1.5 py-0.5 rounded">
                            Class Teacher
                          </span>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleRemoveAssignment(a.id)}
                            className="text-[#94A3B8] hover:text-red-600"
                            title="Remove class assignment"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Teacher Modal */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-[#E5ECF8] rounded-2xl w-full max-w-md p-5 shadow-xl my-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
              <h3 className="font-display text-base font-bold text-[#263247]">
                {editingTeacher ? `Edit Teacher — ${editingTeacher.fullName}` : 'Add Teacher'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#263247] hover:bg-[#F8FAFF]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {modalError}
              </div>
            )}

            <form onSubmit={handleSaveTeacher} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">
                    Gmail Address *
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="teacher@gmail.com"
                    className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">
                    Teacher Code {editingTeacher ? '*' : '(optional)'}
                  </label>
                  <input
                    type="text"
                    required={Boolean(editingTeacher)}
                    value={teacherCode}
                    onChange={(e) => setTeacherCode(e.target.value)}
                    placeholder="Auto-generated"
                    className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">Phone</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">Subjects</label>
                  <input
                    type="text"
                    value={subjectsText}
                    onChange={(e) => setSubjectsText(e.target.value)}
                    placeholder="Math, Physics"
                    className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              {!editingTeacher && (
                <div className="p-2.5 rounded-xl border border-[#5B8DEF]/25 bg-[#5B8DEF]/8 text-[11.5px] text-[#2E5EC4] leading-snug">
                  A teacher login account will be created automatically using this Gmail address
                  and a strong random password. The generated password will be shown once after
                  registration.
                </div>
              )}

              <div className="space-y-1.5 pt-1 text-xs text-[#263247] bg-[#F8FAFF] p-3 rounded-xl border border-[#E5ECF8]">
                <div className="text-[11px] font-semibold text-[#64748B] mb-1">
                  Attendance Permissions
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canMarkAttendance}
                    onChange={(e) => setCanMarkAttendance(e.target.checked)}
                    className="accent-[#5B8DEF]"
                  />
                  <span>Can mark attendance manually</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canScanQr}
                    onChange={(e) => setCanScanQr(e.target.checked)}
                    className="accent-[#5B8DEF]"
                  />
                  <span>Can scan student QR passes</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={canManualVerify}
                    onChange={(e) => setCanManualVerify(e.target.checked)}
                    className="accent-[#5B8DEF]"
                  />
                  <span>Can confirm photo &amp; ID verification</span>
                </label>
              </div>

              <div className="pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Saving...' : editingTeacher ? 'Save Changes' : 'Add Teacher'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Class Modal */}
      {assignTeacher && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white border border-[#E5ECF8] rounded-2xl w-full max-w-sm p-5 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
              <h3 className="font-display text-base font-bold text-[#263247]">
                Assign {assignTeacher.fullName}
              </h3>
              <button
                type="button"
                onClick={() => setAssignTeacher(null)}
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#263247]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalError && (
              <div className="mt-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {modalError}
              </div>
            )}

            <form onSubmit={handleAssignClass} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Class *</label>
                <select
                  value={assignClassId}
                  onChange={(e) => {
                    setAssignClassId(Number(e.target.value));
                    setAssignDivId('');
                  }}
                  className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                >
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Division</label>
                <select
                  value={assignDivId}
                  onChange={(e) => setAssignDivId(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                >
                  <option value="">All Divisions</option>
                  {(selectedCls?.divisions || []).map((d) => (
                    <option key={d.id} value={d.id}>
                      Division {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Subject</label>
                <input
                  type="text"
                  value={assignSubject}
                  onChange={(e) => setAssignSubject(e.target.value)}
                  placeholder="e.g., Mathematics"
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-[#263247] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isClassTeacher}
                  onChange={(e) => setIsClassTeacher(e.target.checked)}
                  className="accent-[#5B8DEF]"
                />
                <span>Assign as Class Teacher</span>
              </label>

              <div className="pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssignTeacher(null)}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Assigning...' : 'Assign'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Teacher Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white border border-[#E5ECF8] rounded-2xl w-full max-w-sm p-5 shadow-xl">
            <h3 className="font-display text-base font-bold text-[#263247]">
              Delete {deleteTarget.fullName}?
            </h3>
            <p className="text-xs text-[#64748B] mt-1.5 leading-relaxed">
              This will permanently remove this teacher record, revoke their class assignments, and
              disable sign-in access for their linked teacher account. You can also deactivate the
              teacher instead if you want to keep historical assignments.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmDelete}
                className="h-9 px-3.5 rounded-xl bg-[#EF6B6B] hover:bg-[#DC5555] text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy ? 'Removing...' : 'Delete Teacher'}
              </button>
            </div>
          </div>
        </div>
      )}
      {generatedCredentials && (
        <TeacherCredentialsModal
          credentials={generatedCredentials}
          onClose={() => setGeneratedCredentials(null)}
        />
      )}
    </div>
  );
};
