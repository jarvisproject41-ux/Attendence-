import React, { useCallback, useEffect, useState } from 'react';
import { Fingerprint, KeyRound, ShieldCheck, User } from 'lucide-react';
import { apiRequest, setMemorySessionToken } from '../lib/api.ts';
import { displayInstituteName, useBranding } from '../lib/branding.tsx';
import { enrollDevicePasskey, getPasskeyStatus, type PasskeyStatus } from '../lib/webauthn.ts';
import type { AuthUser, OrganizationInfo } from '../types.ts';

interface ProfileViewProps {
  user: AuthUser;
  organization: OrganizationInfo | null;
  onUserUpdated: (user: AuthUser) => void;
}

interface PasskeySummary {
  id: string;
  label: string;
  createdAt: string;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  user,
  organization,
  onUserUpdated,
}) => {
  const { branding } = useBranding();
  const [fullName, setFullName] = useState(user.fullName);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('This Device');
  const [saving, setSaving] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyStatus, setPasskeyStatus] = useState<PasskeyStatus>(() => getPasskeyStatus());
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPasskeys = useCallback(async () => {
    try {
      const res = await apiRequest<{ passkeys: PasskeySummary[] }>('/api/auth/me');
      setPasskeys(res.passkeys || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    setFullName(user.fullName);
    loadPasskeys();
  }, [user, loadPasskeys]);

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ user: AuthUser; token?: string }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: fullName.trim(),
          ...(newPassword ? { currentPassword, newPassword } : {}),
        }),
      });
      if (res.token) {
        setMemorySessionToken(res.token);
      }
      onUserUpdated(res.user);
      setCurrentPassword('');
      setNewPassword('');
      setMessage('Profile updated.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleEnrollPasskey = async () => {
    const currentStatus = getPasskeyStatus();
    setPasskeyStatus(currentStatus);
    if (!currentStatus.createAllowed) {
      setMessage(null);
      setError(
        currentStatus.createBlockedReason ||
          'Passkey enrollment is unavailable in this environment.'
      );
      return;
    }

    setPasskeyBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await enrollDevicePasskey(passkeyLabel.trim() || 'Device Passkey');
      setPasskeys(res.passkeys || []);
      setMessage('Device passkey registered. You can now use it on the sign-in screen.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to register passkey');
    } finally {
      setPasskeyStatus(getPasskeyStatus());
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      <div>
        <h1 className="font-display text-xl font-bold text-[#263247]">Profile & Security</h1>
        <p className="text-xs text-[#64748B] mt-0.5">
          Manage your account information, password, and biometric device passkeys.
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/12 text-xs text-[#236B59]">
          {message}
        </div>
      )}

      <div className="dp-card p-5 flex items-center gap-4">
        <div className="w-12 h-12 rounded-2xl bg-[#5B8DEF] text-white flex items-center justify-center font-display font-bold text-lg shrink-0 shadow-xs">
          {user.fullName.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <div className="text-sm font-bold text-[#263247] truncate">{user.fullName}</div>
          <div className="text-xs text-[#64748B] truncate">{user.email}</div>
          <div className="text-[11px] text-[#64748B] mt-1 capitalize flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#55BFA5]" />
            <span>
              Role:{' '}
              <strong className="text-[#263247]">
                {user.role === 'admin' ? (user.isSuperAdmin ? 'Super Admin' : 'Admin') : user.role}
              </strong>
              {organization ? ` · ${displayInstituteName(organization.name, branding)}` : ''}
            </span>
          </div>
        </div>
      </div>

      <form onSubmit={handleUpdateProfile} className="dp-card p-5 space-y-4">
        <h2 className="font-display text-sm font-bold text-[#263247] flex items-center gap-2">
          <User className="w-4 h-4 text-[#5B8DEF]" />
          <span>Account Details & Password</span>
        </h2>

        <div>
          <label className="block text-xs font-medium text-[#263247] mb-1">Full Name</label>
          <input
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
          />
        </div>

        <div className="pt-2 border-t border-[#EDF2FC] grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#263247] mb-1">
              Current Password (if changing)
            </label>
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Current password"
              className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#263247] mb-1">
              New Password (optional)
            </label>
            <div className="relative">
              <KeyRound className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-2.5" />
              <input
                type="password"
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 6 characters"
                className="w-full h-9 pl-8 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50 shadow-xs"
          >
            {saving ? 'Updating...' : 'Save Profile'}
          </button>
        </div>
      </form>

      {user.requiresLoginCode ? (
        <div className="dp-card p-5 space-y-2">
          <h2 className="font-display text-sm font-bold text-[#263247] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#7C5CE6]" />
            <span>Unique Login Verification Code</span>
          </h2>
          <p className="text-xs text-[#64748B] leading-relaxed">
            Your Admin account requires your assigned Gmail address, password, and unique login
            verification code every time you sign in. If you need a new code or lose access, ask
            your Super Admin to regenerate it from <strong className="text-[#263247]">Manage Admins</strong>.
          </p>
        </div>
      ) : (
        <div className="dp-card p-5 space-y-4">
          <div>
            <h2 className="font-display text-sm font-bold text-[#263247] flex items-center gap-2">
              <Fingerprint className="w-4 h-4 text-[#A78BFA]" />
              <span>Device Passkey Authentication</span>
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Register this device&apos;s platform authenticator (fingerprint, Face ID, or PIN) for
              faster sign-in.
            </p>
          </div>

          {passkeyStatus.supported ? (
            <div className="space-y-2.5">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  disabled={!passkeyStatus.createAllowed || passkeyBusy}
                  value={passkeyLabel}
                  onChange={(e) => setPasskeyLabel(e.target.value)}
                  placeholder="Device name (e.g. Android Phone)"
                  className="flex-1 h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF] disabled:bg-[#F8FAFF] disabled:text-[#94A3B8]"
                />
                <button
                  type="button"
                  disabled={passkeyBusy || !passkeyStatus.createAllowed}
                  onClick={handleEnrollPasskey}
                  className="h-9 px-4 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-semibold text-[#5B8DEF] inline-flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Fingerprint className="w-4 h-4 text-[#A78BFA]" />
                  <span>{passkeyBusy ? 'Enrolling...' : 'Enroll Passkey'}</span>
                </button>
              </div>
              {!passkeyStatus.createAllowed && passkeyStatus.createBlockedReason && (
                <p className="text-xs text-[#64748B] bg-[#F8FAFF] border border-[#DCE5F5] rounded-xl px-3 py-2">
                  {passkeyStatus.createBlockedReason}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-[#64748B]">
              {passkeyStatus.createBlockedReason ||
                'WebAuthn passkeys are unavailable in this browser context.'}
            </p>
          )}

          {passkeys.length > 0 && (
            <div className="divide-y divide-[#F1F5FF] border border-[#E5ECF8] rounded-xl overflow-hidden">
              {passkeys.map((pk) => (
                <div key={pk.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#263247]">{pk.label}</span>
                  <span className="font-mono text-[#64748B]">
                    {new Date(pk.createdAt).toLocaleDateString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
