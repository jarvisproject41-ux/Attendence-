import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Edit2,
  KeyRound,
  MapPin,
  Phone,
  QrCode,
  ShieldAlert,
  Trash2,
  Upload,
  User,
  UserCheck,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { GeneratedStudentCredentials, StudentAccountStatus } from '../types.ts';
import { QrPassModal } from './QrPassModal.tsx';
import { StudentCredentialsModal } from './StudentCredentialsModal.tsx';

interface StudentDetailModalProps {
  studentId: number;
  isAdmin: boolean;
  onClose: () => void;
  onUpdated: () => void;
  onEdit?: (studentId: number) => void;
  onCredentialsGenerated?: (credentials: GeneratedStudentCredentials) => void;
}

interface StudentDetailResponse {
  student: {
    id: number;
    studentCode: string;
    userId?: number | null;
    accountStatus?: StudentAccountStatus;
    loginEmail?: string;
    fullName: string;
    rollNumber: string;
    className: string;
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
  };
  photoMeta: {
    consentGiven: boolean;
    consentBy: string;
    retentionDays: number;
  } | null;
  qrPass: {
    tokenValue: string;
    status: string;
  } | null;
  history: Array<{
    id: number;
    attendanceDate: string;
    status: string;
    checkInTime: string | null;
    checkOutTime?: string | null;
    verificationMethod: string | null;
    verificationStatus: string | null;
  }>;
}

export const StudentDetailModal: React.FC<StudentDetailModalProps> = ({
  studentId,
  isAdmin,
  onClose,
  onUpdated,
  onEdit,
  onCredentialsGenerated,
}) => {
  const [data, setData] = useState<StudentDetailResponse | null>(null);
  const [photoSrc, setPhotoSrc] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [verifyingContact, setVerifyingContact] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [confirmAccountAction, setConfirmAccountAction] = useState<'reset' | 'deactivate' | null>(
    null
  );
  const [provisionEmail, setProvisionEmail] = useState('');
  const [accountNotice, setAccountNotice] = useState<string | null>(null);
  const [localCredentials, setLocalCredentials] = useState<GeneratedStudentCredentials | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<StudentDetailResponse>(`/api/students/${studentId}`);
      setData(detail);
      setProvisionEmail(detail.student.loginEmail || detail.student.email || '');
      if (detail.photoMeta) {
        try {
          const p = await apiRequest<{ imageData: string }>(`/api/students/${studentId}/photo`);
          setPhotoSrc(p.imageData);
        } catch {
          setPhotoSrc(null);
        }
      } else {
        setPhotoSrc(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load student details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [studentId]);

  const handleReplacePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !data) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiRequest(`/api/students/${studentId}/photo`, {
          method: 'PUT',
          body: JSON.stringify({
            photoData: String(reader.result),
            consentGiven: true,
            consentBy: data.student.guardianName || data.student.fullName,
          }),
        });
        await load();
        onUpdated();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to replace photo');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDeletePhoto = async () => {
    try {
      await apiRequest(`/api/students/${studentId}/photo`, { method: 'DELETE' });
      setPhotoSrc(null);
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete photo');
    }
  };

  const handleVerifyContact = async () => {
    setVerifyingContact(true);
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ contactVerified: true }),
      });
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to verify parent contact');
    } finally {
      setVerifyingContact(false);
    }
  };

  const surfaceCredentials = (creds: GeneratedStudentCredentials) => {
    if (onCredentialsGenerated) {
      onCredentialsGenerated(creds);
    } else {
      setLocalCredentials(creds);
    }
  };

  const handleCreateStudentAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountBusy(true);
    setError(null);
    setAccountNotice(null);
    try {
      const res = await apiRequest<{ credentials: GeneratedStudentCredentials }>(
        `/api/students/${studentId}/account`,
        {
          method: 'POST',
          body: JSON.stringify({ email: provisionEmail.trim().toLowerCase() }),
        }
      );
      surfaceCredentials(res.credentials);
      setAccountNotice('Student login account created and linked.');
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create student login account');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleResetStudentPassword = async () => {
    setAccountBusy(true);
    setConfirmAccountAction(null);
    setError(null);
    setAccountNotice(null);
    try {
      const res = await apiRequest<{ credentials: GeneratedStudentCredentials }>(
        `/api/students/${studentId}/account/reset-password`,
        { method: 'POST' }
      );
      surfaceCredentials(res.credentials);
      setAccountNotice('Password reset. Older active sessions have been signed out.');
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reset student password');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleToggleStudentAccountStatus = async (nextActive: boolean) => {
    setAccountBusy(true);
    setConfirmAccountAction(null);
    setError(null);
    setAccountNotice(null);
    try {
      await apiRequest(`/api/students/${studentId}/account/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      setAccountNotice(
        nextActive
          ? 'Student login access has been activated.'
          : 'Student login access has been deactivated. Attendance records remain preserved.'
      );
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update student login status');
    } finally {
      setAccountBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-3xl p-5 my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
          <h3 className="font-display text-base font-bold text-[#263247]">
            Student Profile &amp; Attendance History
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && (
          <div className="py-12 text-center text-xs text-[#64748B]">Loading profile...</div>
        )}
        {error && (
          <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        {!loading && data && (
          <div className="mt-4 space-y-5">
            {/* Header + Photo */}
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              <div className="w-24 h-24 rounded-2xl border border-[#DCE5F5] bg-[#EEF3FE] overflow-hidden flex items-center justify-center shrink-0">
                {photoSrc ? (
                  <img
                    src={photoSrc}
                    alt={data.student.fullName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center text-[#5B8DEF]">
                    <User className="w-7 h-7" />
                    <span className="text-[10px] font-semibold mt-0.5">No photo</span>
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-0 w-full">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-display text-base font-bold text-[#263247]">
                        {data.student.fullName}
                      </h4>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-md ${
                          data.student.isActive
                            ? 'bg-[#55BFA5]/15 text-[#2F846F]'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {data.student.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <div className="text-xs text-[#64748B] font-mono mt-0.5">
                      {data.student.studentCode} · Adm {data.student.admissionNumber || '—'} · Roll{' '}
                      {data.student.rollNumber} · {data.student.className} - Section{' '}
                      {data.student.divisionName}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {isAdmin && onEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit(data.student.id)}
                        className="h-8 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-semibold text-[#263247] flex items-center gap-1.5"
                      >
                        <Edit2 className="w-3.5 h-3.5 text-[#5B8DEF]" />
                        <span>Edit Profile</span>
                      </button>
                    )}
                    {data.qrPass && (
                      <button
                        type="button"
                        onClick={() => setShowQrModal(true)}
                        className="h-8 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-semibold text-[#5B8DEF] flex items-center gap-1.5"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>QR Pass</span>
                      </button>
                    )}
                  </div>
                </div>

                {isAdmin && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <label className="h-7 px-2.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-[11px] font-medium text-[#263247] flex items-center gap-1 cursor-pointer">
                      <Upload className="w-3 h-3 text-[#5B8DEF]" />
                      <span>{photoSrc ? 'Replace Photo' : 'Upload Photo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleReplacePhoto}
                        className="hidden"
                      />
                    </label>
                    {photoSrc && (
                      <button
                        type="button"
                        onClick={handleDeletePhoto}
                        className="h-7 px-2.5 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-[11px] font-medium flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete Photo</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Academic & Personal Details */}
            <div className="p-3.5 rounded-2xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2.5 text-xs">
              <div className="font-display font-bold text-[#263247] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Academic &amp; Personal Details</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <div className="text-[#64748B]">Gender</div>
                  <div className="text-[#263247] font-medium">{data.student.gender || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">Date of Birth</div>
                  <div className="text-[#263247] font-mono">{data.student.dateOfBirth || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">Blood Group</div>
                  <div className="text-[#263247] font-mono">{data.student.bloodGroup || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">Admission Date</div>
                  <div className="text-[#263247] font-mono">
                    {data.student.admissionDate || '—'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[#64748B]">Email Address</div>
                  <div className="text-[#263247] truncate font-medium">
                    {data.student.email || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Student Phone</div>
                  <div className="text-[#263247] font-mono">{data.student.phone || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">Photo Consent</div>
                  <div className="text-[#379E85] font-medium">
                    {data.student.photoConsent ? 'Recorded' : 'Not on file'}
                  </div>
                </div>
              </div>
              {data.student.notes && (
                <div className="pt-2 border-t border-[#E5ECF8] text-[11.5px] text-[#64748B]">
                  Notes: <span className="text-[#263247]">{data.student.notes}</span>
                </div>
              )}
            </div>

            {/* Student Login Account (Admin Management) */}
            {isAdmin && (
              <div className="p-3.5 rounded-2xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-display font-bold text-[#263247] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span>Student Login Account</span>
                  </div>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                      data.student.accountStatus === 'active'
                        ? 'bg-[#5B8DEF]/12 text-[#2E5EC4]'
                        : data.student.accountStatus === 'deactivated'
                          ? 'bg-[#EF6B6B]/12 text-[#B83232]'
                          : 'bg-slate-100 text-[#64748B]'
                    }`}
                  >
                    {data.student.accountStatus === 'active'
                      ? 'Login Active'
                      : data.student.accountStatus === 'deactivated'
                        ? 'Login Deactivated'
                        : 'No Login Account'}
                  </span>
                </div>

                {accountNotice && (
                  <div className="px-3 py-2 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/12 text-[11.5px] text-[#236B59]">
                    {accountNotice}
                  </div>
                )}

                {data.student.accountStatus === 'active' ||
                data.student.accountStatus === 'deactivated' ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[#64748B]">Login ID (Gmail / Email)</div>
                      <div className="text-[#263247] font-mono font-semibold truncate">
                        {data.student.loginEmail || data.student.email || '—'}
                      </div>
                      <p className="text-[11px] text-[#64748B] mt-1">
                        {data.student.accountStatus === 'deactivated'
                          ? 'Sign-in is disabled. All attendance and academic records remain preserved.'
                          : 'Passwords are stored securely using one-way hashing and shown only once when generated or reset.'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {confirmAccountAction ? (
                        <div className="inline-flex items-center gap-1.5 bg-white border border-[#DCE5F5] rounded-xl px-2.5 py-1.5">
                          <span className="text-[11px] font-medium text-[#263247]">
                            {confirmAccountAction === 'reset'
                              ? 'Generate new password?'
                              : 'Deactivate login?'}
                          </span>
                          <button
                            type="button"
                            disabled={accountBusy}
                            onClick={() =>
                              confirmAccountAction === 'reset'
                                ? handleResetStudentPassword()
                                : handleToggleStudentAccountStatus(false)
                            }
                            className="h-6 px-2 rounded-lg bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-[11px] font-semibold disabled:opacity-50"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmAccountAction(null)}
                            className="h-6 px-2 rounded-lg border border-[#DCE5F5] text-[11px] text-[#64748B]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={accountBusy}
                            onClick={() => setConfirmAccountAction('reset')}
                            className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-semibold text-[#263247] inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-[#5B8DEF]" />
                            <span>Reset Password</span>
                          </button>
                          {data.student.accountStatus === 'active' ? (
                            <button
                              type="button"
                              disabled={accountBusy}
                              onClick={() => setConfirmAccountAction('deactivate')}
                              className="h-8 px-3 rounded-xl border border-[#EF6B6B]/40 bg-white hover:bg-red-50 text-xs font-semibold text-[#D64B4B] inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <UserX className="w-3.5 h-3.5" />
                              <span>Deactivate Login</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={accountBusy}
                              onClick={() => handleToggleStudentAccountStatus(true)}
                              className="h-8 px-3 rounded-xl border border-[#55BFA5]/50 bg-white hover:bg-[#55BFA5]/10 text-xs font-semibold text-[#2F846F] inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Activate Login</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <form
                    onSubmit={handleCreateStudentAccount}
                    className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5"
                  >
                    <div className="flex-1 min-w-0">
                      <label className="block text-[11px] text-[#64748B] mb-1">
                        Student Gmail / Email (Login ID)
                      </label>
                      <input
                        type="email"
                        required
                        value={provisionEmail}
                        onChange={(e) => setProvisionEmail(e.target.value)}
                        placeholder="student@gmail.com"
                        className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={accountBusy}
                      className="h-8 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 shrink-0"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{accountBusy ? 'Creating...' : 'Create Login Account'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* Parent, Guardian & WhatsApp Details */}
            <div className="p-3.5 rounded-2xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-display font-bold text-[#263247] flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-[#55BFA5]" />
                  <span>Parent, Guardian &amp; Contact Information</span>
                </div>
                {data.student.contactVerified ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2F846F] bg-[#55BFA5]/15 px-2 py-0.5 rounded-md">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Parent Contact Verified</span>
                  </span>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#8A6709] bg-[#F4CE62]/25 px-2 py-0.5 rounded-md">
                      <ShieldAlert className="w-3 h-3" />
                      <span>SMS Paused Until Contact Verified</span>
                    </span>
                    {isAdmin && (
                      <button
                        type="button"
                        disabled={verifyingContact}
                        onClick={handleVerifyContact}
                        className="text-[11px] font-semibold text-[#5B8DEF] hover:underline disabled:opacity-50"
                      >
                        {verifyingContact ? 'Verifying...' : 'Mark Verified'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <div className="text-[#64748B]">Father&apos;s Name</div>
                  <div className="text-[#263247] font-medium">
                    {data.student.fatherName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Mother&apos;s Name</div>
                  <div className="text-[#263247] font-medium">
                    {data.student.motherName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Parent / Guardian</div>
                  <div className="text-[#263247] font-medium">
                    {data.student.guardianName || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B] flex items-center gap-1">
                    <Phone className="w-3 h-3 text-[#5B8DEF]" />
                    <span>Parent Mobile (SMS)</span>
                  </div>
                  <div className="text-[#263247] font-mono font-semibold">
                    {data.student.guardianContact || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">WhatsApp Number</div>
                  <div className="text-[#263247] font-mono">
                    {data.student.whatsappNumber || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Alternate Mobile</div>
                  <div className="text-[#263247] font-mono">
                    {data.student.alternateMobile || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Emergency Contact</div>
                  <div className="text-[#D64B4B] font-mono font-medium">
                    {data.student.emergencyContact || '—'}
                  </div>
                </div>
              </div>
            </div>

            {/* Residential Address */}
            <div className="p-3.5 rounded-2xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2 text-xs">
              <div className="font-display font-bold text-[#263247] flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#A78BFA]" />
                <span>Address Details</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-4">
                  <div className="text-[#64748B]">Street / Complete Address</div>
                  <div className="text-[#263247]">{data.student.address || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">City</div>
                  <div className="text-[#263247]">{data.student.city || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">State</div>
                  <div className="text-[#263247]">{data.student.state || '—'}</div>
                </div>
                <div>
                  <div className="text-[#64748B]">PIN Code</div>
                  <div className="text-[#263247] font-mono">{data.student.pinCode || '—'}</div>
                </div>
              </div>
            </div>

            {/* Attendance History */}
            <div>
              <h5 className="font-display text-xs font-bold text-[#263247] mb-2">
                Attendance History
              </h5>
              {data.history.length === 0 ? (
                <div className="p-6 border border-[#E5ECF8] rounded-2xl text-center text-xs text-[#64748B]">
                  No attendance records logged yet.
                </div>
              ) : (
                <div className="border border-[#E5ECF8] rounded-2xl overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                      <tr>
                        <th className="text-left font-semibold px-3 py-2">Date</th>
                        <th className="text-left font-semibold px-3 py-2">Status</th>
                        <th className="text-left font-semibold px-3 py-2">Check-in</th>
                        <th className="text-left font-semibold px-3 py-2">Check-out</th>
                        <th className="text-left font-semibold px-3 py-2">Verification</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5FF]">
                      {data.history.map((h) => (
                        <tr key={h.id}>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.attendanceDate}
                          </td>
                          <td className="px-3 py-2 capitalize">
                            <span
                              className={
                                h.status === 'present'
                                  ? 'text-[#379E85] font-medium'
                                  : h.status === 'absent'
                                    ? 'text-[#D64B4B] font-medium'
                                    : 'text-[#64748B]'
                              }
                            >
                              {h.status.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.checkInTime
                              ? new Date(h.checkInTime).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.checkOutTime
                              ? new Date(h.checkOutTime).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-[#64748B]">
                            {(h.verificationMethod || 'manual_register').replace(/_/g, ' ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {showQrModal && data?.qrPass && (
        <QrPassModal
          title={data.student.fullName}
          subtitle={`Roll ${data.student.rollNumber} · ${data.student.className} - Section ${data.student.divisionName}`}
          tokenValue={data.qrPass.tokenValue}
          status={data.qrPass.status}
          studentId={data.student.id}
          canManage={isAdmin}
          onClose={() => setShowQrModal(false)}
          onPassChanged={() => load()}
        />
      )}

      {localCredentials && (
        <StudentCredentialsModal
          credentials={localCredentials}
          onClose={() => setLocalCredentials(null)}
        />
      )}
    </div>
  );
};
