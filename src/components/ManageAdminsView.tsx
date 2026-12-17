import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AdminAccountItem, AuthUser, GeneratedAdminCredentials } from '../types.ts';
import { AdminCredentialsModal } from './AdminCredentialsModal.tsx';

interface ManageAdminsViewProps {
  user: AuthUser;
}

type ConfirmAction =
  | { kind: 'deactivate'; admin: AdminAccountItem }
  | { kind: 'activate'; admin: AdminAccountItem }
  | { kind: 'delete'; admin: AdminAccountItem };

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

export const ManageAdminsView: React.FC<ManageAdminsViewProps> = ({ user }) => {
  const isSuperAdmin = user.role === 'admin' && Boolean(user.isSuperAdmin);

  const [admins, setAdmins] = useState<AdminAccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Add New Admin modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [passwordMode, setPasswordMode] = useState<'auto' | 'custom'>('auto');
  const [customPassword, setCustomPassword] = useState('');
  const [showCustomPassword, setShowCustomPassword] = useState(false);
  const [codeMode, setCodeMode] = useState<'auto' | 'custom'>('auto');
  const [customCode, setCustomCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Rotate credentials modal state
  const [rotateTarget, setRotateTarget] = useState<AdminAccountItem | null>(null);
  const [rotatePasswordEnabled, setRotatePasswordEnabled] = useState(true);
  const [rotatePasswordMode, setRotatePasswordMode] = useState<'auto' | 'custom'>('auto');
  const [rotateCustomPassword, setRotateCustomPassword] = useState('');
  const [showRotatePassword, setShowRotatePassword] = useState(false);
  const [rotateCodeEnabled, setRotateCodeEnabled] = useState(true);
  const [rotateCodeMode, setRotateCodeMode] = useState<'auto' | 'custom'>('auto');
  const [rotateCustomCode, setRotateCustomCode] = useState('');
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  // Confirm modal & one-time generated credentials modal
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [generatedCredentials, setGeneratedCredentials] =
    useState<GeneratedAdminCredentials | null>(null);

  const loadAdmins = useCallback(async () => {
    if (!isSuperAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ admins: AdminAccountItem[] }>('/api/admins', {
        cache: 'no-store',
      });
      setAdmins(res.admins || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load admin accounts');
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    void loadAdmins();
  }, [loadAdmins]);

  if (!isSuperAdmin) {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <div className="dp-card p-6 text-center space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <h2 className="font-display text-base font-bold text-[#263247]">
            Super Admin Access Required
          </h2>
          <p className="text-xs text-[#64748B]">
            Only the permanent Super Admin can view or manage additional Admin accounts.
          </p>
        </div>
      </div>
    );
  }

  const openAddModal = () => {
    setFullName('');
    setEmail('');
    setPasswordMode('auto');
    setCustomPassword('');
    setShowCustomPassword(false);
    setCodeMode('auto');
    setCustomCode('');
    setFormError(null);
    setShowAddModal(true);
  };

  const openRotateModal = (admin: AdminAccountItem) => {
    setRotateTarget(admin);
    setRotatePasswordEnabled(true);
    setRotatePasswordMode('auto');
    setRotateCustomPassword('');
    setShowRotatePassword(false);
    setRotateCodeEnabled(true);
    setRotateCodeMode('auto');
    setRotateCustomCode('');
    setRotateError(null);
  };

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (passwordMode === 'custom' && customPassword.length < 8) {
      setFormError('Admin password must be at least 8 characters.');
      return;
    }
    if (codeMode === 'custom' && customCode.trim().length < 6) {
      setFormError('Unique login verification code must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        admin: AdminAccountItem;
        credentials: GeneratedAdminCredentials;
      }>('/api/admins', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: email.trim().toLowerCase(),
          ...(passwordMode === 'custom' ? { password: customPassword } : {}),
          ...(codeMode === 'custom' ? { loginCode: customCode.trim().toUpperCase() } : {}),
        }),
      });
      setShowAddModal(false);
      setBanner(`Admin account created for ${res.admin.email}.`);
      setGeneratedCredentials(res.credentials);
      await loadAdmins();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to create admin account');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRotateCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotateTarget) return;
    setRotateError(null);

    if (!rotatePasswordEnabled && !rotateCodeEnabled) {
      setRotateError('Select at least one credential to update.');
      return;
    }
    if (rotatePasswordEnabled && rotatePasswordMode === 'custom' && rotateCustomPassword.length < 8) {
      setRotateError('Admin password must be at least 8 characters.');
      return;
    }
    if (rotateCodeEnabled && rotateCodeMode === 'custom' && rotateCustomCode.trim().length < 6) {
      setRotateError('Unique login verification code must be at least 6 characters.');
      return;
    }

    setRotating(true);
    try {
      const res = await apiRequest<{
        admin: AdminAccountItem | null;
        credentials: GeneratedAdminCredentials;
      }>(`/api/admins/${rotateTarget.id}/credentials`, {
        method: 'POST',
        body: JSON.stringify({
          rotatePassword: rotatePasswordEnabled,
          rotateLoginCode: rotateCodeEnabled,
          ...(rotatePasswordEnabled && rotatePasswordMode === 'custom'
            ? { password: rotateCustomPassword }
            : {}),
          ...(rotateCodeEnabled && rotateCodeMode === 'custom'
            ? { loginCode: rotateCustomCode.trim().toUpperCase() }
            : {}),
        }),
      });
      const targetEmail = rotateTarget.email;
      setRotateTarget(null);
      setBanner(`Updated login credentials for ${targetEmail} and signed out older sessions.`);
      setGeneratedCredentials(res.credentials);
      await loadAdmins();
    } catch (err: unknown) {
      setRotateError(err instanceof Error ? err.message : 'Failed to update credentials');
    } finally {
      setRotating(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    setActionBusy(true);
    setError(null);
    setBanner(null);
    try {
      if (confirmAction.kind === 'delete') {
        await apiRequest(`/api/admins/${confirmAction.admin.id}`, {
          method: 'DELETE',
        });
        setBanner(`Removed admin account ${confirmAction.admin.email}.`);
      } else {
        const nextActive = confirmAction.kind === 'activate';
        await apiRequest(`/api/admins/${confirmAction.admin.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: nextActive }),
        });
        setBanner(
          nextActive
            ? `Reactivated admin account ${confirmAction.admin.email}.`
            : `Deactivated admin account ${confirmAction.admin.email} and ended active sessions.`
        );
      }
      setConfirmAction(null);
      await loadAdmins();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed');
      setConfirmAction(null);
    } finally {
      setActionBusy(false);
    }
  };

  const superAdminCount = admins.filter((a) => a.isSuperAdmin).length;
  const additionalAdmins = admins.filter((a) => !a.isSuperAdmin);
  const activeAdditionalCount = additionalAdmins.filter((a) => a.isActive).length;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold text-[#263247] flex items-center gap-2">
            <Shield className="w-5 h-5 text-[#7C5CE6]" />
            <span>Manage Admins</span>
          </h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Create and control additional Admin accounts with unique login verification codes. The
            original Super Admin account is permanent.
          </p>
        </div>
        <button
          type="button"
          onClick={openAddModal}
          className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Add New Admin</span>
        </button>
      </div>

      {/* Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="dp-card p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[#64748B]">Permanent Super Admin</div>
            <div className="font-mono text-xl font-bold text-[#263247] mt-1 tabular-nums">
              {superAdminCount}
            </div>
            <div className="text-[10.5px] text-[#64748B]">Protected · cannot be removed</div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center">
            <ShieldCheck className="w-4.5 h-4.5" />
          </div>
        </div>

        <div className="dp-card p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[#64748B]">Active Additional Admins</div>
            <div className="font-mono text-xl font-bold text-[#263247] mt-1 tabular-nums">
              {activeAdditionalCount}
            </div>
            <div className="text-[10.5px] text-[#64748B]">
              {additionalAdmins.length} total assigned
            </div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[#55BFA5]/15 text-[#2F846F] flex items-center justify-center">
            <UserCheck className="w-4.5 h-4.5" />
          </div>
        </div>

        <div className="dp-card p-4 flex items-center justify-between">
          <div>
            <div className="text-[11px] font-medium text-[#64748B]">Additional Admin Login</div>
            <div className="text-sm font-bold text-[#263247] mt-1.5">3-Field Verification</div>
            <div className="text-[10.5px] text-[#64748B]">Gmail + Password + Unique Code</div>
          </div>
          <div className="w-9 h-9 rounded-xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center">
            <KeyRound className="w-4.5 h-4.5" />
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-500 hover:text-red-700"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {banner && (
        <div className="p-3 rounded-xl bg-[#55BFA5]/12 border border-[#55BFA5]/40 text-xs text-[#236B59] flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{banner}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-[#236B59]/70 hover:text-[#236B59]"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Admin Accounts List */}
      <div className="dp-card overflow-hidden">
        <div className="px-4 py-3 border-b border-[#EDF2FC] flex items-center justify-between gap-2 bg-[#F8FAFF]/60">
          <h2 className="text-xs font-bold text-[#263247] uppercase tracking-wider">
            Administrator Accounts ({admins.length})
          </h2>
          <button
            type="button"
            onClick={() => void loadAdmins()}
            disabled={loading}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#64748B] hover:text-[#263247] disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && admins.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#64748B]">Loading admin accounts...</div>
        ) : admins.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#64748B]">No admin accounts found.</div>
        ) : (
          <div className="divide-y divide-[#EDF2FC]">
            {admins.map((admin) => (
              <div
                key={admin.id}
                className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-[#F8FAFF]/50 transition-colors"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center font-display font-bold text-sm shrink-0 ${
                      admin.isSuperAdmin
                        ? 'bg-[#7C5CE6] text-white'
                        : admin.isActive
                          ? 'bg-[#5B8DEF]/15 text-[#2E5EC4]'
                          : 'bg-slate-100 text-[#64748B]'
                    }`}
                  >
                    {(admin.fullName || admin.email).charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-[#263247] truncate">
                        {admin.fullName}
                      </span>
                      {admin.isSuperAdmin ? (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#A78BFA]/20 text-[#5B41B8] inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" />
                          <span>Super Admin</span>
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#5B8DEF]/12 text-[#2E5EC4]">
                          Admin
                        </span>
                      )}
                      {admin.isPermanent && (
                        <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-md bg-[#F1F5FF] text-[#526077] border border-[#DCE5F5]">
                          Permanent
                        </span>
                      )}
                      {!admin.isSuperAdmin && (
                        <span
                          className={`text-[10.5px] font-medium px-2 py-0.5 rounded-md ${
                            admin.isActive
                              ? 'bg-[#55BFA5]/15 text-[#236B59]'
                              : 'bg-red-50 text-red-700 border border-red-200'
                          }`}
                        >
                          {admin.isActive ? 'Active' : 'Deactivated'}
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-[#64748B] truncate">{admin.email}</div>

                    <div className="text-[11px] text-[#64748B] flex items-center gap-3 flex-wrap">
                      <span>
                        {admin.requiresLoginCode
                          ? 'Sign-in: Gmail + Password + Unique Login Code (encrypted)'
                          : 'Sign-in: Primary account (full control)'}
                      </span>
                      <span>· Added {formatDate(admin.createdAt)}</span>
                      {admin.createdByName && <span>· Created by {admin.createdByName}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap md:justify-end shrink-0">
                  {admin.isPermanent ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F8FAFF] border border-[#E5ECF8] text-[11px] font-medium text-[#64748B]">
                      <Lock className="w-3 h-3 text-[#7C5CE6]" />
                      <span>Protected account</span>
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => openRotateModal(admin)}
                        className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1 transition-colors"
                      >
                        <KeyRound className="w-3.5 h-3.5 text-[#7C5CE6]" />
                        <span>Reset Credentials</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            kind: admin.isActive ? 'deactivate' : 'activate',
                            admin,
                          })
                        }
                        className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                          admin.isActive
                            ? 'border-amber-200 bg-amber-50/70 hover:bg-amber-50 text-amber-800'
                            : 'border-[#55BFA5]/40 bg-[#55BFA5]/10 hover:bg-[#55BFA5]/20 text-[#236B59]'
                        }`}
                      >
                        {admin.isActive ? (
                          <>
                            <UserX className="w-3.5 h-3.5" />
                            <span>Deactivate</span>
                          </>
                        ) : (
                          <>
                            <UserCheck className="w-3.5 h-3.5" />
                            <span>Activate</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ kind: 'delete', admin })}
                        className="h-8 px-2.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-medium text-red-600 inline-flex items-center gap-1 transition-colors"
                        aria-label={`Remove ${admin.fullName}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Security note */}
      <div className="dp-card p-4 bg-[#F8FAFF]/80 text-[11.5px] text-[#64748B] flex items-start gap-2.5 leading-relaxed">
        <ShieldCheck className="w-4 h-4 text-[#55BFA5] shrink-0 mt-0.5" />
        <div>
          <strong className="text-[#263247]">Role separation:</strong> Additional Admins can manage
          daily school operations (classes, schedules, students, attendance, reports, and messages),
          but they <strong className="text-[#263247]">cannot</strong> view or create other Admin or
          Super Admin accounts, create Teacher accounts, or modify your permanent Super Admin
          account. Passwords and unique login codes are stored hashed and are never displayed again
          after closing the one-time credentials window.
        </div>
      </div>

      {/* Add New Admin Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-[#263247]/45 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-admin-title"
            className="dp-card w-full max-w-md p-5 my-auto space-y-4"
          >
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#EDF2FC]">
              <div>
                <h2 id="add-admin-title" className="font-display text-base font-bold text-[#263247]">
                  Add New Admin
                </h2>
                <p className="text-[11.5px] text-[#64748B] mt-0.5">
                  Assign a Gmail address, password, and unique login verification code.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F8FAFF]"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateAdmin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Full Name *
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Priya Sharma"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Gmail Address (Login ID) *
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@gmail.com"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              {/* Password option */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-medium text-[#263247]">Password</label>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F1F5FF] border border-[#E5ECF8]">
                  <button
                    type="button"
                    onClick={() => setPasswordMode('auto')}
                    className={`h-8 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors ${
                      passwordMode === 'auto'
                        ? 'bg-white text-[#263247] shadow-2xs'
                        : 'text-[#64748B] hover:text-[#263247]'
                    }`}
                  >
                    <Sparkles className="w-3 h-3 text-[#5B8DEF]" />
                    <span>Auto-generate</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasswordMode('custom')}
                    className={`h-8 rounded-lg text-xs font-semibold transition-colors ${
                      passwordMode === 'custom'
                        ? 'bg-white text-[#263247] shadow-2xs'
                        : 'text-[#64748B] hover:text-[#263247]'
                    }`}
                  >
                    Set custom
                  </button>
                </div>
                {passwordMode === 'auto' ? (
                  <p className="text-[11px] text-[#64748B]">
                    A strong 14-character random password will be generated on the server.
                  </p>
                ) : (
                  <div className="relative">
                    <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                    <input
                      type={showCustomPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      maxLength={128}
                      value={customPassword}
                      onChange={(e) => setCustomPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full h-9 pl-9 pr-9 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowCustomPassword((prev) => !prev)}
                      className="absolute right-2.5 top-2.5 text-[#64748B] hover:text-[#263247]"
                      aria-label={showCustomPassword ? 'Hide password' : 'Show password'}
                    >
                      {showCustomPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              {/* Unique Login Verification Code option */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-medium text-[#263247]">
                  Unique Login Verification Code
                </label>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#F1F5FF] border border-[#E5ECF8]">
                  <button
                    type="button"
                    onClick={() => setCodeMode('auto')}
                    className={`h-8 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors ${
                      codeMode === 'auto'
                        ? 'bg-white text-[#263247] shadow-2xs'
                        : 'text-[#64748B] hover:text-[#263247]'
                    }`}
                  >
                    <Sparkles className="w-3 h-3 text-[#7C5CE6]" />
                    <span>Auto-generate</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeMode('custom')}
                    className={`h-8 rounded-lg text-xs font-semibold transition-colors ${
                      codeMode === 'custom'
                        ? 'bg-white text-[#263247] shadow-2xs'
                        : 'text-[#64748B] hover:text-[#263247]'
                    }`}
                  >
                    Set custom
                  </button>
                </div>
                {codeMode === 'auto' ? (
                  <p className="text-[11px] text-[#64748B]">
                    A unique verification code (e.g. ADM-7K4P-9M2X) will be generated automatically.
                  </p>
                ) : (
                  <div>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                      <input
                        type="text"
                        required
                        minLength={6}
                        maxLength={32}
                        value={customCode}
                        onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                        placeholder="e.g. ADM-2026-ALPHA"
                        className="w-full h-9 pl-9 pr-3 text-sm font-mono uppercase border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                      />
                    </div>
                    <p className="text-[10.5px] text-[#64748B] mt-1">
                      6–32 characters; letters, numbers, and hyphens only. Must be unique.
                    </p>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EDF2FC]">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  disabled={submitting}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Creating...' : 'Create Admin Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Rotate Credentials Modal */}
      {rotateTarget && (
        <div className="fixed inset-0 z-50 bg-[#263247]/45 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rotate-admin-title"
            className="dp-card w-full max-w-md p-5 my-auto space-y-4"
          >
            <div className="flex items-start justify-between gap-2 pb-3 border-b border-[#EDF2FC]">
              <div>
                <h2
                  id="rotate-admin-title"
                  className="font-display text-base font-bold text-[#263247]"
                >
                  Reset Admin Credentials
                </h2>
                <p className="text-[11.5px] text-[#64748B] mt-0.5 truncate">
                  {rotateTarget.fullName} · {rotateTarget.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRotateTarget(null)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F8FAFF]"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {rotateError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {rotateError}
              </div>
            )}

            <form onSubmit={handleRotateCredentials} className="space-y-3.5">
              {/* Password toggle */}
              <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#263247] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rotatePasswordEnabled}
                    onChange={(e) => setRotatePasswordEnabled(e.target.checked)}
                    className="rounded border-[#DCE5F5]"
                  />
                  <span>Update Password</span>
                </label>
                {rotatePasswordEnabled && (
                  <div className="space-y-2 pl-5">
                    <div className="flex items-center gap-3 text-[11.5px]">
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="rotatePwMode"
                          checked={rotatePasswordMode === 'auto'}
                          onChange={() => setRotatePasswordMode('auto')}
                        />
                        <span>Auto-generate</span>
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="rotatePwMode"
                          checked={rotatePasswordMode === 'custom'}
                          onChange={() => setRotatePasswordMode('custom')}
                        />
                        <span>Set custom</span>
                      </label>
                    </div>
                    {rotatePasswordMode === 'custom' && (
                      <div className="relative">
                        <input
                          type={showRotatePassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          maxLength={128}
                          value={rotateCustomPassword}
                          onChange={(e) => setRotateCustomPassword(e.target.value)}
                          placeholder="Minimum 8 characters"
                          className="w-full h-8.5 pl-3 pr-8 text-xs border border-[#DCE5F5] rounded-lg bg-white focus:outline-none focus:border-[#5B8DEF]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowRotatePassword((prev) => !prev)}
                          className="absolute right-2 top-2 text-[#64748B]"
                          aria-label={showRotatePassword ? 'Hide password' : 'Show password'}
                        >
                          {showRotatePassword ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Login code toggle */}
              <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#263247] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rotateCodeEnabled}
                    onChange={(e) => setRotateCodeEnabled(e.target.checked)}
                    className="rounded border-[#DCE5F5]"
                  />
                  <span>Update Unique Login Verification Code</span>
                </label>
                {rotateCodeEnabled && (
                  <div className="space-y-2 pl-5">
                    <div className="flex items-center gap-3 text-[11.5px]">
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="rotateCodeMode"
                          checked={rotateCodeMode === 'auto'}
                          onChange={() => setRotateCodeMode('auto')}
                        />
                        <span>Auto-generate</span>
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="rotateCodeMode"
                          checked={rotateCodeMode === 'custom'}
                          onChange={() => setRotateCodeMode('custom')}
                        />
                        <span>Set custom</span>
                      </label>
                    </div>
                    {rotateCodeMode === 'custom' && (
                      <input
                        type="text"
                        required
                        minLength={6}
                        maxLength={32}
                        value={rotateCustomCode}
                        onChange={(e) => setRotateCustomCode(e.target.value.toUpperCase())}
                        placeholder="e.g. ADM-2026-BETA"
                        className="w-full h-8.5 px-3 text-xs font-mono uppercase border border-[#DCE5F5] rounded-lg bg-white focus:outline-none focus:border-[#5B8DEF]"
                      />
                    )}
                  </div>
                )}
              </div>

              <p className="text-[11px] text-[#64748B]">
                Updating credentials immediately signs out any active sessions for this Admin.
              </p>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EDF2FC]">
                <button
                  type="button"
                  onClick={() => setRotateTarget(null)}
                  disabled={rotating}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={rotating}
                  className="h-9 px-4 rounded-xl bg-[#7C5CE6] hover:bg-[#6A4BD6] text-white text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
                >
                  {rotating ? 'Updating...' : 'Save & Show Credentials'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Deactivate / Activate / Remove Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-[#263247]/45 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="dp-card w-full max-w-sm p-5 space-y-4"
          >
            <div className="space-y-1.5">
              <h3 className="font-display text-base font-bold text-[#263247]">
                {confirmAction.kind === 'delete'
                  ? 'Remove Admin Account?'
                  : confirmAction.kind === 'deactivate'
                    ? 'Deactivate Admin Account?'
                    : 'Reactivate Admin Account?'}
              </h3>
              <p className="text-xs text-[#64748B] leading-relaxed">
                {confirmAction.kind === 'delete'
                  ? `Permanently remove ${confirmAction.admin.fullName} (${confirmAction.admin.email})? They will no longer be able to sign in. Existing student and attendance records will be preserved.`
                  : confirmAction.kind === 'deactivate'
                    ? `Deactivate ${confirmAction.admin.fullName} (${confirmAction.admin.email})? Their active sessions will end immediately and they will not be able to sign in until reactivated.`
                    : `Restore sign-in access for ${confirmAction.admin.fullName} (${confirmAction.admin.email})? They will still need their Gmail, password, and unique login code.`}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                disabled={actionBusy}
                className="h-8.5 px-3.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmAction()}
                disabled={actionBusy}
                className={`h-8.5 px-4 rounded-xl text-white text-xs font-semibold transition-colors disabled:opacity-50 ${
                  confirmAction.kind === 'delete'
                    ? 'bg-red-600 hover:bg-red-700'
                    : confirmAction.kind === 'deactivate'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-[#55BFA5] hover:bg-[#44AD93]'
                }`}
              >
                {actionBusy
                  ? 'Processing...'
                  : confirmAction.kind === 'delete'
                    ? 'Remove Admin'
                    : confirmAction.kind === 'deactivate'
                      ? 'Deactivate'
                      : 'Activate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-time Credentials Display Modal */}
      {generatedCredentials && (
        <AdminCredentialsModal
          credentials={generatedCredentials}
          onClose={() => setGeneratedCredentials(null)}
        />
      )}
    </div>
  );
};
