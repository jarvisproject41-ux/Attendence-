import React, { useEffect, useRef, useState } from 'react';
import { Fingerprint, KeyRound, Lock, Mail, User } from 'lucide-react';
import { ApiError, apiRequest, setMemorySessionToken } from '../lib/api.ts';
import { BrandMark, displayInstituteName, useBranding } from '../lib/branding.tsx';
import { signInWithGoogle } from '../lib/firebase.ts';
import { getPasskeyStatus, type PasskeyStatus, signInWithDevicePasskey } from '../lib/webauthn.ts';
import type { AuthUser } from '../types.ts';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const { branding } = useBranding();
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [statusChecked, setStatusChecked] = useState<boolean>(false);
  const [registrationOpen, setRegistrationOpen] = useState<boolean>(false);
  const [orgName, setOrgName] = useState('Institute Portal');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginCode, setLoginCode] = useState('');
  const [loginCodeRequired, setLoginCodeRequired] = useState(false);
  const loginCodeInputRef = useRef<HTMLInputElement | null>(null);
  const [resetStage, setResetStage] = useState<'request' | 'confirm'>('request');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [passkeyStatus, setPasskeyStatus] = useState<PasskeyStatus>(() => getPasskeyStatus());
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{
      hasAdmin: boolean;
      registrationOpen?: boolean;
      registrationLocked?: boolean;
      verificationUnavailable?: boolean;
      organizationName: string;
    }>('/api/auth/bootstrap-status', { cache: 'no-store' })
      .then((res) => {
        if (!active) return;
        const canRegister =
          res.registrationOpen === true &&
          res.registrationLocked !== true &&
          res.verificationUnavailable !== true;
        setRegistrationOpen(canRegister);
        setStatusChecked(true);
        if (res.organizationName) {
          setOrgName(displayInstituteName(res.organizationName, branding));
        }
        if (canRegister) {
          setMode('register');
        } else {
          setMode((prev) => (prev === 'register' ? 'login' : prev));
        }
        if (res.verificationUnavailable) {
          setInfo(
            'Unable to verify initial registration status right now. Existing users can sign in below.'
          );
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setRegistrationOpen(false);
        setStatusChecked(true);
        setMode((prev) => (prev === 'register' ? 'login' : prev));
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to connect to the workspace database.'
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          ...(loginCode.trim() ? { loginCode: loginCode.trim().toUpperCase() } : {}),
        }),
      });
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid authentication response from server.');
      }
      setLoginCode('');
      setLoginCodeRequired(false);
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (
        err instanceof ApiError &&
        err.data &&
        typeof err.data === 'object' &&
        (err.data as { requiresLoginCode?: unknown }).requiresLoginCode === true
      ) {
        setLoginCodeRequired(true);
        window.setTimeout(() => loginCodeInputRef.current?.focus(), 20);
      }
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registrationOpen) {
      setMode('login');
      setError('Public registration is permanently closed. Please sign in.');
      return;
    }
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        token: string;
        user: AuthUser;
        registrationLocked?: boolean;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          email,
          password,
          organizationName: orgName,
        }),
      });
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid registration response from server.');
      }
      setRegistrationOpen(false);
      setMode('login');
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 403) {
        setRegistrationOpen(false);
        setMode('login');
      }
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const { idToken } = await signInWithGoogle();
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid Google sign-in response from server.');
      }
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (
        err instanceof ApiError &&
        err.data &&
        typeof err.data === 'object' &&
        (err.data as { requiresLoginCode?: unknown }).requiresLoginCode === true
      ) {
        setMode('login');
        setLoginCodeRequired(true);
        window.setTimeout(() => loginCodeInputRef.current?.focus(), 20);
      }
      setError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyLogin = async () => {
    const currentStatus = getPasskeyStatus();
    setPasskeyStatus(currentStatus);
    if (!currentStatus.getAllowed) {
      setError(
        currentStatus.getBlockedReason ||
          'Passkey sign-in is unavailable in this environment.'
      );
      return;
    }
    if (!email.trim()) {
      setError('Enter your email address first to sign in with a device passkey.');
      return;
    }
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const res = (await signInWithDevicePasskey(email.trim())) as {
        token: string;
        user: AuthUser;
      };
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid passkey response from server.');
      }
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Passkey authentication failed');
    } finally {
      setPasskeyStatus(getPasskeyStatus());
      setLoading(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      if (resetStage === 'request') {
        const res = await apiRequest<{ message: string }>('/api/auth/password-reset/request', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setInfo(res.message);
        setResetStage('confirm');
      } else {
        const res = await apiRequest<{ message: string }>('/api/auth/password-reset/confirm', {
          method: 'POST',
          body: JSON.stringify({ email, resetCode, newPassword }),
        });
        setInfo(res.message);
        setMode('login');
        setResetStage('request');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFF] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-[410px]">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark size="lg" />
            <div className="min-w-0">
              <span className="font-display text-xl font-bold tracking-tight text-[#263247] block leading-tight truncate">
                {branding.websiteName}
              </span>
              <span className="text-[11.5px] text-[#64748B] truncate block">
                {displayInstituteName(orgName, branding).toLowerCase() ===
                branding.websiteName.trim().toLowerCase()
                  ? 'School Attendance & Verification'
                  : displayInstituteName(orgName, branding)}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#5B8DEF]" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#55BFA5]" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#FFB86B]" />
          </div>
        </div>

        <div className="dp-card p-6">
          <div className="mb-5">
            <h1 className="font-display text-lg font-bold text-[#263247]">
              {mode === 'login'
                ? `Sign in to ${branding.websiteName}`
                : mode === 'register' && registrationOpen
                  ? 'Create Super Admin account'
                  : 'Reset password'}
            </h1>
            <p className="text-xs text-[#64748B] mt-1">
              {mode === 'login'
                ? 'Digital class register, QR passes, and photo verification.'
                : mode === 'register' && registrationOpen
                  ? 'No users exist yet. The first registered account becomes the Super Admin, and public registration will be permanently closed afterward.'
                  : 'Request a reset code or confirm a code issued by your Super Admin.'}
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700">
              {error}
            </div>
          )}

          {info && (
            <div className="mb-4 p-3 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/12 text-xs text-[#236B59]">
              {info}
            </div>
          )}

          {mode !== 'reset' && (
            <>
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full h-10 px-4 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-sm font-medium text-[#263247] flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48">
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
                <span>Sign in with Google</span>
              </button>

              <div className="relative my-5">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-[#EDF2FC]" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white px-2.5 text-[#94A3B8]">or with email</span>
                </div>
              </div>
            </>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Email / Gmail
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-[#263247]">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setError(null);
                      setInfo(null);
                    }}
                    className="text-xs text-[#5B8DEF] hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-[#263247]">
                    Unique Login Code
                  </label>
                  <span
                    className={`text-[10.5px] font-medium ${
                      loginCodeRequired ? 'text-amber-700' : 'text-[#64748B]'
                    }`}
                  >
                    {loginCodeRequired ? 'Required for this Admin' : 'Additional Admins only'}
                  </span>
                </div>
                <div className="relative">
                  <KeyRound
                    className={`w-4 h-4 absolute left-3 top-2.5 ${
                      loginCodeRequired ? 'text-amber-600' : 'text-[#94A3B8]'
                    }`}
                  />
                  <input
                    ref={loginCodeInputRef}
                    type="text"
                    autoComplete="one-time-code"
                    maxLength={32}
                    value={loginCode}
                    onChange={(e) => {
                      setLoginCode(e.target.value.toUpperCase());
                      if (loginCodeRequired && e.target.value.trim()) {
                        setLoginCodeRequired(false);
                      }
                    }}
                    placeholder="e.g. ADM-7K4P-9M2X"
                    className={`w-full h-9 pl-9 pr-3 text-sm font-mono uppercase rounded-xl focus:outline-none border transition-colors ${
                      loginCodeRequired
                        ? 'border-amber-400 bg-amber-50/40 focus:border-amber-500'
                        : 'border-[#DCE5F5] focus:border-[#5B8DEF]'
                    }`}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-9.5 rounded-xl bg-[#5B8DEF] text-white text-sm font-semibold hover:bg-[#4A7CE0] transition-colors disabled:opacity-50 shadow-xs"
              >
                {loading ? 'Signing in...' : 'Sign in'}
              </button>

              <p className="text-[11px] text-[#64748B] text-center leading-snug">
                Additional Admins enter Gmail, password, and unique login code. Teachers and
                students leave the code blank.
              </p>

              {passkeyStatus.supported && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={handlePasskeyLogin}
                    disabled={loading || !passkeyStatus.getAllowed}
                    className="w-full h-9 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Fingerprint className="w-4 h-4 text-[#A78BFA]" />
                    <span>Sign in with Device Passkey</span>
                  </button>
                  {!passkeyStatus.getAllowed && passkeyStatus.getBlockedReason && (
                    <p className="text-[11px] text-[#64748B] leading-snug">
                      {passkeyStatus.getBlockedReason}
                    </p>
                  )}
                </div>
              )}
            </form>
          )}

          {mode === 'register' && registrationOpen && (
            <form onSubmit={handleRegister} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  School / Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Full Name</label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Full name"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Email</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@school.edu"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full h-9 pl-9 pr-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full h-9.5 rounded-xl bg-[#5B8DEF] text-white text-sm font-semibold hover:bg-[#4A7CE0] transition-colors disabled:opacity-50 shadow-xs"
              >
                {loading ? 'Creating Super Admin...' : 'Register as Super Admin'}
              </button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleResetSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@school.edu"
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              {resetStage === 'confirm' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#263247] mb-1">
                      Admin-Issued Reset Code
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-[#94A3B8] absolute left-3 top-2.5" />
                      <input
                        type="text"
                        required
                        value={resetCode}
                        onChange={(e) => setResetCode(e.target.value)}
                        placeholder="8-character code"
                        className="w-full h-9 pl-9 pr-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#263247] mb-1">
                      New Password
                    </label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Minimum 6 characters"
                      className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full h-9.5 rounded-xl bg-[#5B8DEF] text-white text-sm font-semibold hover:bg-[#4A7CE0] transition-colors disabled:opacity-50"
              >
                {loading
                  ? 'Processing...'
                  : resetStage === 'request'
                    ? 'Request Reset'
                    : 'Confirm New Password'}
              </button>

              {resetStage === 'request' && (
                <button
                  type="button"
                  onClick={() => setResetStage('confirm')}
                  className="w-full text-xs text-[#64748B] hover:text-[#263247]"
                >
                  Already have a reset code? Enter it
                </button>
              )}
            </form>
          )}

          <div className="mt-5 pt-4 border-t border-[#EDF2FC] flex items-center justify-between text-xs text-[#64748B]">
            {mode === 'login' ? (
              statusChecked && registrationOpen ? (
                <>
                  <span>First-time setup?</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('register');
                      setError(null);
                      setInfo(null);
                    }}
                    className="font-semibold text-[#5B8DEF] hover:underline"
                  >
                    Register
                  </button>
                </>
              ) : statusChecked ? (
                <span className="w-full text-center text-[11px] text-[#64748B]">
                  Public registration is disabled. Contact your Super Admin for an account.
                </span>
              ) : (
                <span className="w-full text-center text-[11px] text-[#94A3B8]">
                  Checking workspace status...
                </span>
              )
            ) : (
              <>
                <span>Already have an account?</span>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setInfo(null);
                  }}
                  className="font-semibold text-[#5B8DEF] hover:underline"
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
