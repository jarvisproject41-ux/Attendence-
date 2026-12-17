import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  User,
  UserPlus,
} from 'lucide-react';
import campusAtriumImg from '../assets/images/campus_atrium_login_1797504625095.jpg';
import { ApiError, apiRequest, setMemorySessionToken } from '../lib/api.ts';
import { BrandMark, displayInstituteName, useBranding } from '../lib/branding.tsx';
import { firebaseSignOut, signInWithGoogle } from '../lib/firebase.ts';
import { getPasskeyStatus, type PasskeyStatus, signInWithDevicePasskey } from '../lib/webauthn.ts';
import type { AuthUser } from '../types.ts';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

type PortalRole = 'teacher' | 'student' | 'admin';
type SubView = 'login' | 'signup' | 'reset';

interface RoleMeta {
  id: PortalRole;
  index: string;
  label: string;
  cardDescription: string;
  loginTitle: string;
  loginSubtitle: string;
  loginEndpoint: string;
  emailPlaceholder: string;
  buttonLabel: string;
  signUpLabel: string | null;
  signUpPrompt: string | null;
  panelCaption: string;
  icon: React.ComponentType<{ className?: string }>;
  iconBoxClass: string;
  iconClass: string;
  cardHoverClass: string;
  ctaClass: string;
  linkClass: string;
  focusClass: string;
  arrowClass: string;
}

const ROLE_OPTIONS: RoleMeta[] = [
  {
    id: 'teacher',
    index: '01',
    label: 'Teacher',
    cardDescription: 'Mark daily attendance, scan QR passes, and message classes.',
    loginTitle: 'Teacher Login',
    loginSubtitle: 'Sign in with your school-issued faculty email and password.',
    loginEndpoint: '/api/auth/teacher/login',
    emailPlaceholder: 'teacher@gmail.com',
    buttonLabel: 'Sign in as Teacher',
    signUpLabel: 'Teacher Sign Up',
    signUpPrompt: 'Need a faculty account?',
    panelCaption: 'Faculty portal for class registers, QR scanning, and verified student records.',
    icon: BookOpenCheck,
    iconBoxClass: 'bg-[#EFF6FF] border border-[#DBEAFE]',
    iconClass: 'text-[#1D4ED8]',
    cardHoverClass: 'hover:border-[#93C5FD] focus-visible:ring-[#1D4ED8]',
    ctaClass: 'bg-[#1D4ED8] hover:bg-[#1E40AF] focus-visible:ring-[#1D4ED8]',
    linkClass: 'text-[#1D4ED8] hover:text-[#1E40AF]',
    focusClass: 'focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15',
    arrowClass: 'text-[#1D4ED8]',
  },
  {
    id: 'student',
    index: '02',
    label: 'Student',
    cardDescription: 'Check attendance history, digital QR pass, and school messages.',
    loginTitle: 'Student Login',
    loginSubtitle: 'Sign in with your registered student email and password.',
    loginEndpoint: '/api/auth/student/login',
    emailPlaceholder: 'student@gmail.com',
    buttonLabel: 'Sign in as Student',
    signUpLabel: 'Student Sign Up',
    signUpPrompt: 'Need a student account?',
    panelCaption: 'Student portal for personal attendance history, QR passes, and notices.',
    icon: GraduationCap,
    iconBoxClass: 'bg-[#F0FDFA] border border-[#CCFBF1]',
    iconClass: 'text-[#0F766E]',
    cardHoverClass: 'hover:border-[#5EEAD4] focus-visible:ring-[#0F766E]',
    ctaClass: 'bg-[#0F766E] hover:bg-[#115E59] focus-visible:ring-[#0F766E]',
    linkClass: 'text-[#0F766E] hover:text-[#115E59]',
    focusClass: 'focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15',
    arrowClass: 'text-[#0F766E]',
  },
  {
    id: 'admin',
    index: '03',
    label: 'Admin',
    cardDescription: 'Manage classes, faculty, student accounts, and portal settings.',
    loginTitle: 'Admin Login',
    loginSubtitle: 'Enter your administrator credentials and security code when assigned.',
    loginEndpoint: '/api/auth/admin/login',
    emailPlaceholder: 'admin@gmail.com',
    buttonLabel: 'Sign in as Admin',
    signUpLabel: null,
    signUpPrompt: null,
    panelCaption: 'Protected administrative console with Super Admin governance and verification codes.',
    icon: ShieldCheck,
    iconBoxClass: 'bg-[#F1F5F9] border border-[#CBD5E1]',
    iconClass: 'text-[#0F172A]',
    cardHoverClass: 'hover:border-[#94A3B8] focus-visible:ring-[#0F172A]',
    ctaClass: 'bg-[#0F172A] hover:bg-[#1E293B] focus-visible:ring-[#0F172A]',
    linkClass: 'text-[#0F172A] hover:text-[#334155]',
    focusClass: 'focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15',
    arrowClass: 'text-[#0F172A]',
  },
];

const SIGNUP_GUIDANCE: Record<
  'teacher' | 'student',
  {
    title: string;
    subtitle: string;
    policy: string;
    steps: Array<{ num: string; title: string; detail: string }>;
  }
> = {
  teacher: {
    title: 'Teacher Sign Up',
    subtitle: 'Faculty accounts are provisioned through authorized Super Admin onboarding.',
    policy:
      'To protect student records and attendance data, unrestricted public registration is disabled. Only the Super Admin can authorize new Teacher accounts.',
    steps: [
      {
        num: '01',
        title: 'Share your Gmail address',
        detail: 'Provide your full name and Gmail address to your school Super Admin.',
      },
      {
        num: '02',
        title: 'Receive generated credentials',
        detail:
          'When added to the Teachers directory, your account is automatically created with a secure password and all three attendance permissions.',
      },
      {
        num: '03',
        title: 'Sign in or activate',
        detail:
          'Use your email and password on Teacher Login, or activate a pre-registered Gmail account with Google below.',
      },
    ],
  },
  student: {
    title: 'Student Sign Up',
    subtitle: 'Student accounts are created through the school registration system.',
    policy:
      'To keep campus profiles verified and secure, unrestricted public registration is disabled. Accounts are automatically generated when your school enrolls you.',
    steps: [
      {
        num: '01',
        title: 'Confirm your enrollment',
        detail: 'Make sure your class, section, and Gmail address are submitted to the school office.',
      },
      {
        num: '02',
        title: 'Receive generated credentials',
        detail:
          'Once registered in the Students directory, your login ID, secure password, and QR pass are generated automatically.',
      },
      {
        num: '03',
        title: 'Sign in or activate',
        detail:
          'Return to Student Login with your issued credentials, or activate a pre-registered Gmail account with Google below.',
      },
    ],
  },
};

const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

const GoogleGlyph: React.FC = () => (
  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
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
);

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const { branding } = useBranding();
  const [selectedRole, setSelectedRole] = useState<PortalRole | null>(null);
  const [subView, setSubView] = useState<SubView>('login');
  const [showBootstrapRegister, setShowBootstrapRegister] = useState(false);

  const [statusChecked, setStatusChecked] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [orgName, setOrgName] = useState('Institute Portal');
  const [academicYear, setAcademicYear] = useState('');
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  // Form state (cleared whenever switching roles or returning to role selection)
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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

  const activeRoleMeta = selectedRole
    ? ROLE_OPTIONS.find((r) => r.id === selectedRole) ?? null
    : null;

  useEffect(() => {
    let active = true;
    apiRequest<{
      hasAdmin: boolean;
      registrationOpen?: boolean;
      registrationLocked?: boolean;
      verificationUnavailable?: boolean;
      organizationName: string;
      academicYear?: string;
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
        if (res.academicYear) {
          setAcademicYear(res.academicYear);
        }
        if (canRegister) {
          setShowBootstrapRegister(true);
          setSelectedRole(null);
        } else {
          setShowBootstrapRegister(false);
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
        setShowBootstrapRegister(false);
        setStatusChecked(true);
        setError(
          err instanceof Error ? err.message : 'Unable to connect to the workspace database.'
        );
      });
    return () => {
      active = false;
    };
  }, []);

  const clearCredentials = () => {
    setEmail('');
    setPassword('');
    setShowPassword(false);
    setLoginCode('');
    setLoginCodeRequired(false);
    setResetCode('');
    setNewPassword('');
    setResetStage('request');
    setError(null);
    setInfo(null);
  };

  const handleSelectRole = (role: PortalRole) => {
    clearCredentials();
    setShowBootstrapRegister(false);
    setSelectedRole(role);
    setSubView('login');
  };

  const handleBackToRoles = () => {
    clearCredentials();
    setShowBootstrapRegister(false);
    setSelectedRole(null);
    setSubView('login');
  };

  const handleOpenSubView = (next: SubView) => {
    setError(null);
    setInfo(null);
    setShowPassword(false);
    setLoginCodeRequired(false);
    if (next === 'reset') {
      setResetStage('request');
      setResetCode('');
      setNewPassword('');
    }
    setSubView(next);
  };

  const handleRoleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRoleMeta) return;
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const payload: Record<string, string> = {
        email: email.trim(),
        password,
      };
      if (activeRoleMeta.id === 'admin' && loginCode.trim()) {
        payload.loginCode = loginCode.trim().toUpperCase();
      }
      const res = await apiRequest<{ token: string; user: AuthUser }>(
        activeRoleMeta.loginEndpoint,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid authentication response from server.');
      }
      if (res.user.role !== activeRoleMeta.id) {
        throw new Error(
          `This account is not authorized for the ${activeRoleMeta.label} portal. Please go back and select your assigned portal.`
        );
      }
      clearCredentials();
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (
        activeRoleMeta.id === 'admin' &&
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

  const handleBootstrapRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registrationOpen) {
      setShowBootstrapRegister(false);
      setError('Public registration is permanently closed. Please select a portal to sign in.');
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
          fullName: fullName.trim(),
          email: email.trim(),
          password,
          organizationName: orgName.trim(),
        }),
      });
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid registration response from server.');
      }
      setRegistrationOpen(false);
      setShowBootstrapRegister(false);
      clearCredentials();
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 403) {
        setRegistrationOpen(false);
        setShowBootstrapRegister(false);
      }
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async (expectedRole: PortalRole) => {
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const { idToken } = await signInWithGoogle();
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken, expectedRole }),
      });
      if (!res?.user?.role || !res?.token) {
        await firebaseSignOut().catch(() => {});
        throw new Error('Invalid Google sign-in response from server.');
      }
      if (res.user.role !== expectedRole) {
        await firebaseSignOut().catch(() => {});
        throw new Error(
          'This Google account does not belong to the selected portal. Please go back and choose your assigned portal.'
        );
      }
      clearCredentials();
      setMemorySessionToken(res.token);
      onAuthenticated(res.user);
    } catch (err: unknown) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
        void firebaseSignOut().catch(() => {});
      }
      if (
        expectedRole === 'admin' &&
        err instanceof ApiError &&
        err.data &&
        typeof err.data === 'object' &&
        (err.data as { requiresLoginCode?: unknown }).requiresLoginCode === true
      ) {
        setSubView('login');
        setLoginCodeRequired(true);
        window.setTimeout(() => loginCodeInputRef.current?.focus(), 20);
      }
      setError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyLogin = async (expectedRole: PortalRole) => {
    const currentStatus = getPasskeyStatus();
    setPasskeyStatus(currentStatus);
    if (!currentStatus.getAllowed) {
      setError(
        currentStatus.getBlockedReason || 'Passkey sign-in is unavailable in this environment.'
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
      const res = (await signInWithDevicePasskey(email.trim(), expectedRole)) as {
        token: string;
        user: AuthUser;
      };
      if (!res?.user?.role || !res?.token) {
        throw new Error('Invalid passkey response from server.');
      }
      if (res.user.role !== expectedRole) {
        throw new Error(
          'This account does not belong to the selected portal. Please go back and choose your assigned portal.'
        );
      }
      clearCredentials();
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
          body: JSON.stringify({ email: email.trim() }),
        });
        setInfo(res.message);
        setResetStage('confirm');
      } else {
        const res = await apiRequest<{ message: string }>('/api/auth/password-reset/confirm', {
          method: 'POST',
          body: JSON.stringify({
            email: email.trim(),
            resetCode: resetCode.trim(),
            newPassword,
          }),
        });
        setInfo(res.message);
        setPassword('');
        setResetCode('');
        setNewPassword('');
        setResetStage('request');
        setSubView('login');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setLoading(false);
    }
  };

  const instituteLabel = displayInstituteName(orgName, branding);
  const subtitleLabel =
    instituteLabel.toLowerCase() === branding.websiteName.trim().toLowerCase()
      ? 'School Management Portal'
      : instituteLabel;

  const viewKey = showBootstrapRegister
    ? 'bootstrap-register'
    : selectedRole
      ? `${selectedRole}-${subView}`
      : 'role-select';

  const canUsePasskey = passkeyStatus.supported && passkeyStatus.getAllowed;
  const activeSignUp =
    selectedRole === 'teacher' || selectedRole === 'student'
      ? SIGNUP_GUIDANCE[selectedRole]
      : null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#F8FAFF] text-[#0F172A] lg:grid lg:grid-cols-12">
        {/* Left architectural institutional panel (desktop) */}
        <aside className="relative hidden lg:flex lg:col-span-5 xl:col-span-5 flex-col justify-between overflow-hidden bg-[#0F172A] p-10 xl:p-12">
          {!heroImgFailed ? (
            <img
              src={campusAtriumImg}
              alt={`${branding.websiteName} campus library atrium`}
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className="absolute inset-0 w-full h-full object-cover object-center"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#0F172A]" />
          )}

          {/* Measured contrast scrim for WCAG AA+ white typography */}
          <div
            className="absolute inset-0 bg-gradient-to-t from-[#0B1324]/95 via-[#0F172A]/60 to-[#0B1324]/60"
            aria-hidden="true"
          />

          <div className="relative z-10 flex items-center gap-3.5 min-w-0">
            <BrandMark size="lg" className="ring-1 ring-white/20" />
            <div className="min-w-0">
              <span className="font-display text-lg font-bold tracking-tight text-white block leading-tight truncate whitespace-nowrap">
                {branding.websiteName}
              </span>
              <span className="text-xs text-slate-300 tracking-wide block mt-0.5 truncate">
                {subtitleLabel}
              </span>
            </div>
          </div>

          <div className="relative z-10 max-w-md">
            <h2 className="font-display text-3xl xl:text-[34px] font-semibold tracking-tight text-white leading-[1.16] text-balance">
              One calm workspace for attendance and verified school records.
            </h2>
            <p className="mt-4 text-sm text-slate-200/90 leading-relaxed">
              {showBootstrapRegister && registrationOpen
                ? 'Complete the one-time Super Admin setup to initialize your school directory and permanently lock public registration.'
                : activeRoleMeta
                  ? activeRoleMeta.panelCaption
                  : 'Dedicated sign-in portals for teachers, students, and administrators keep every account, register, and credential securely separated.'}
            </p>
            <div className="mt-8 pt-5 border-t border-white/15 flex items-center gap-2 text-xs text-slate-300">
              <span>Authorized school access</span>
              {academicYear && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">Session {academicYear}</span>
                </>
              )}
            </div>
          </div>
        </aside>

        {/* Right authentication stage */}
        <main className="lg:col-span-7 xl:col-span-7 min-h-screen flex flex-col justify-between px-5 py-6 sm:px-10 sm:py-9 lg:px-14 xl:px-20">
          {/* Mobile / tablet compact brand header */}
          <header className="flex lg:hidden items-center justify-between gap-4 pb-6">
            <div className="flex items-center gap-3 min-w-0">
              <BrandMark size="md" />
              <div className="min-w-0">
                <span className="font-display text-base font-bold tracking-tight text-[#0F172A] block leading-tight truncate">
                  {branding.websiteName}
                </span>
                <span className="text-xs text-[#64748B] block truncate">{subtitleLabel}</span>
              </div>
            </div>
            {academicYear && (
              <span className="text-xs text-[#64748B] tabular-nums whitespace-nowrap shrink-0">
                {academicYear}
              </span>
            )}
          </header>

          {/* Desktop quiet top spacing & metadata */}
          <div className="hidden lg:flex items-center justify-end text-xs text-[#64748B] min-h-[24px]">
            {academicYear ? (
              <span className="tabular-nums">Academic Year {academicYear}</span>
            ) : (
              <span>{subtitleLabel}</span>
            )}
          </div>

          {/* Centered interactive stage */}
          <div className="flex-1 flex items-center justify-center py-4 sm:py-8">
            <AnimatePresence mode="wait">
              <motion.div
                key={viewKey}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                className={`w-full ${
                  selectedRole === null && !showBootstrapRegister
                    ? 'max-w-[700px]'
                    : 'max-w-[440px]'
                }`}
              >
                {/* VIEW 1: Initial 3-Role Selection */}
                {selectedRole === null && !showBootstrapRegister && (
                  <section aria-labelledby="portal-select-heading">
                    <div className="mb-7 sm:mb-8">
                      <p className="text-xs font-medium text-[#64748B] mb-2">
                        Portal Selection
                      </p>
                      <h1
                        id="portal-select-heading"
                        className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A] text-balance"
                      >
                        Sign in to {branding.websiteName}
                      </h1>
                      <p className="mt-2 text-sm text-[#475569] leading-relaxed">
                        Choose your role below to open its dedicated login screen.
                      </p>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="mb-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2.5"
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                        <span>{error}</span>
                      </div>
                    )}

                    {info && (
                      <div
                        role="status"
                        className="mb-5 p-3.5 rounded-xl border border-teal-200 bg-teal-50 text-xs text-teal-800 flex items-start gap-2.5"
                      >
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-teal-700" />
                        <span>{info}</span>
                      </div>
                    )}

                    <div
                      className="grid grid-cols-1 sm:grid-cols-3 gap-4"
                      role="group"
                      aria-label="Login portal roles"
                    >
                      {ROLE_OPTIONS.map((role) => {
                        const Icon = role.icon;
                        return (
                          <button
                            key={role.id}
                            type="button"
                            onClick={() => handleSelectRole(role.id)}
                            className={`group text-left bg-white border border-[#E2E8F0] rounded-2xl p-5 sm:p-6 flex flex-col justify-between min-h-[156px] sm:min-h-[228px] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 cursor-pointer ${role.cardHoverClass}`}
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2 mb-5">
                                <div
                                  className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105 ${role.iconBoxClass}`}
                                >
                                  <Icon className={`w-5 h-5 ${role.iconClass}`} />
                                </div>
                                <span className="text-xs font-medium text-[#94A3B8] tabular-nums">
                                  {role.index}
                                </span>
                              </div>
                              <h2 className="font-display text-lg font-bold text-[#0F172A] tracking-tight">
                                {role.label}
                              </h2>
                              <p className="mt-1.5 text-[13px] text-[#475569] leading-relaxed">
                                {role.cardDescription}
                              </p>
                            </div>

                            <div className="mt-5 pt-4 border-t border-[#F1F5F9] flex items-center justify-between text-xs font-semibold text-[#0F172A]">
                              <span className="whitespace-nowrap">Continue</span>
                              <ArrowRight
                                className={`w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-1 ${role.arrowClass}`}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
                      {statusChecked && registrationOpen ? (
                        <>
                          <span>No accounts exist in this workspace yet.</span>
                          <button
                            type="button"
                            onClick={() => {
                              clearCredentials();
                              setShowBootstrapRegister(true);
                            }}
                            className="font-semibold text-[#0F172A] underline underline-offset-4 hover:text-[#334155] whitespace-nowrap"
                          >
                            Create first Super Admin
                          </button>
                        </>
                      ) : statusChecked ? (
                        <p>
                          Each role uses its own login flow. Teacher, Student, and Admin credentials
                          cannot be mixed across portals.
                        </p>
                      ) : (
                        <p className="text-[#94A3B8]">Checking workspace status...</p>
                      )}
                    </div>
                  </section>
                )}

                {/* VIEW 2: Selected Role Login / Sign Up / Reset */}
                {activeRoleMeta && !showBootstrapRegister && (
                  <section aria-labelledby="role-panel-heading">
                    <button
                      type="button"
                      onClick={
                        subView === 'login'
                          ? handleBackToRoles
                          : () => handleOpenSubView('login')
                      }
                      className="inline-flex items-center gap-2 min-h-[40px] px-1 -ml-1 mb-4 text-sm font-medium text-[#475569] hover:text-[#0F172A] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0F172A] rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4 shrink-0" />
                      <span>
                        {subView === 'login'
                          ? 'Back to role selection'
                          : `Back to ${activeRoleMeta.label} Login`}
                      </span>
                    </button>

                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-8 shadow-xs">
                      {/* Role header */}
                      <div className="flex items-start gap-3.5 mb-6">
                        <div
                          className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${activeRoleMeta.iconBoxClass}`}
                        >
                          {subView === 'signup' ? (
                            <UserPlus className={`w-5 h-5 ${activeRoleMeta.iconClass}`} />
                          ) : (
                            <activeRoleMeta.icon
                              className={`w-5 h-5 ${activeRoleMeta.iconClass}`}
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <h1
                            id="role-panel-heading"
                            className="font-display text-xl font-bold tracking-tight text-[#0F172A]"
                          >
                            {subView === 'login'
                              ? activeRoleMeta.loginTitle
                              : subView === 'signup' && activeSignUp
                                ? activeSignUp.title
                                : 'Reset Password'}
                          </h1>
                          <p className="mt-1 text-xs sm:text-[13px] text-[#475569] leading-snug">
                            {subView === 'login'
                              ? activeRoleMeta.loginSubtitle
                              : subView === 'signup' && activeSignUp
                                ? activeSignUp.subtitle
                                : 'Request a reset code or confirm one issued by your administrator.'}
                          </p>
                        </div>
                      </div>

                      {error && (
                        <div
                          role="alert"
                          className="mb-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2.5 leading-relaxed"
                        >
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                          <span>{error}</span>
                        </div>
                      )}

                      {info && (
                        <div
                          role="status"
                          className="mb-5 p-3.5 rounded-xl border border-teal-200 bg-teal-50 text-xs text-teal-800 flex items-start gap-2.5 leading-relaxed"
                        >
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-teal-700" />
                          <span>{info}</span>
                        </div>
                      )}

                      {/* SUB-VIEW A: Dedicated Login Form */}
                      {subView === 'login' && (
                        <>
                          <form onSubmit={handleRoleLogin} className="space-y-4">
                            <div>
                              <label
                                htmlFor={`${activeRoleMeta.id}-email`}
                                className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                              >
                                Email Address
                              </label>
                              <div className="relative">
                                <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                  id={`${activeRoleMeta.id}-email`}
                                  name="email"
                                  type="email"
                                  autoComplete="email"
                                  autoFocus
                                  required
                                  value={email}
                                  onChange={(e) => setEmail(e.target.value)}
                                  placeholder={activeRoleMeta.emailPlaceholder}
                                  className={`w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] bg-white border border-[#CBD5E1] rounded-xl focus:outline-none transition-colors ${activeRoleMeta.focusClass}`}
                                />
                              </div>
                            </div>

                            <div>
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <label
                                  htmlFor={`${activeRoleMeta.id}-password`}
                                  className="block text-xs font-semibold text-[#1E293B]"
                                >
                                  Password
                                </label>
                                <button
                                  type="button"
                                  onClick={() => handleOpenSubView('reset')}
                                  className={`text-xs font-medium hover:underline underline-offset-2 whitespace-nowrap cursor-pointer ${activeRoleMeta.linkClass}`}
                                >
                                  Forgot password?
                                </button>
                              </div>
                              <div className="relative">
                                <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                  id={`${activeRoleMeta.id}-password`}
                                  name="password"
                                  type={showPassword ? 'text' : 'password'}
                                  autoComplete="current-password"
                                  required
                                  value={password}
                                  onChange={(e) => setPassword(e.target.value)}
                                  placeholder="Enter your password"
                                  className={`w-full h-11 pl-10 pr-11 text-sm text-[#0F172A] placeholder:text-[#94A3B8] bg-white border border-[#CBD5E1] rounded-xl focus:outline-none transition-colors ${activeRoleMeta.focusClass}`}
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowPassword((prev) => !prev)}
                                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer"
                                >
                                  {showPassword ? (
                                    <EyeOff className="w-4 h-4" />
                                  ) : (
                                    <Eye className="w-4 h-4" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {/* Admin Security Code — rendered strictly on Admin Login */}
                            {activeRoleMeta.id === 'admin' && (
                              <div>
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <label
                                    htmlFor="admin-security-code"
                                    className="block text-xs font-semibold text-[#1E293B]"
                                  >
                                    Admin Security Code
                                  </label>
                                  <span
                                    className={`text-[11px] font-medium ${
                                      loginCodeRequired ? 'text-amber-700' : 'text-[#64748B]'
                                    }`}
                                  >
                                    {loginCodeRequired
                                      ? 'Required for this Admin'
                                      : 'Required for additional Admins'}
                                  </span>
                                </div>
                                <div className="relative">
                                  <KeyRound
                                    className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none ${
                                      loginCodeRequired ? 'text-amber-600' : 'text-[#94A3B8]'
                                    }`}
                                  />
                                  <input
                                    ref={loginCodeInputRef}
                                    id="admin-security-code"
                                    name="loginCode"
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
                                    className={`w-full h-11 pl-10 pr-3.5 text-sm font-mono uppercase rounded-xl focus:outline-none border transition-colors ${
                                      loginCodeRequired
                                        ? 'border-amber-400 bg-amber-50/60 text-[#0F172A] focus:border-amber-600 focus:ring-2 focus:ring-amber-500/20'
                                        : 'border-[#CBD5E1] bg-white text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15'
                                    }`}
                                  />
                                </div>
                                <p className="mt-1.5 text-[11px] text-[#64748B]">
                                  The permanent Super Admin may leave this blank.
                                </p>
                              </div>
                            )}

                            <button
                              type="submit"
                              disabled={loading}
                              className={`w-full h-11 px-5 rounded-xl text-white text-sm font-semibold transition-colors duration-200 disabled:opacity-55 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 whitespace-nowrap cursor-pointer ${activeRoleMeta.ctaClass}`}
                            >
                              {loading ? 'Signing in...' : activeRoleMeta.buttonLabel}
                            </button>
                          </form>

                          <div className="relative my-5" aria-hidden="true">
                            <div className="absolute inset-0 flex items-center">
                              <div className="w-full border-t border-[#E2E8F0]" />
                            </div>
                            <div className="relative flex justify-center text-xs">
                              <span className="bg-white px-3 text-[#64748B]">or</span>
                            </div>
                          </div>

                          <div className="space-y-2.5">
                            <button
                              type="button"
                              onClick={() => handleGoogleSignIn(activeRoleMeta.id)}
                              disabled={loading}
                              className="w-full h-11 px-4 rounded-xl border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-sm font-medium text-[#0F172A] flex items-center justify-center gap-2.5 transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer"
                            >
                              <GoogleGlyph />
                              <span>Continue with Google</span>
                            </button>

                            {canUsePasskey && (
                              <button
                                type="button"
                                onClick={() => handlePasskeyLogin(activeRoleMeta.id)}
                                disabled={loading}
                                className="w-full h-10 px-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#F1F5F9] text-xs font-medium text-[#1E293B] flex items-center justify-center gap-2 transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer"
                              >
                                <Fingerprint className="w-4 h-4 text-[#475569]" />
                                <span>Sign in with Device Passkey</span>
                              </button>
                            )}
                          </div>

                          {/* Role-specific footer */}
                          <div className="mt-6 pt-5 border-t border-[#F1F5F9] text-xs text-[#475569]">
                            {activeRoleMeta.signUpLabel ? (
                              <div className="flex items-center justify-between gap-3">
                                <span>{activeRoleMeta.signUpPrompt}</span>
                                <button
                                  type="button"
                                  onClick={() => handleOpenSubView('signup')}
                                  className={`font-semibold hover:underline underline-offset-4 whitespace-nowrap cursor-pointer ${activeRoleMeta.linkClass}`}
                                >
                                  {activeRoleMeta.signUpLabel}
                                </button>
                              </div>
                            ) : statusChecked && registrationOpen ? (
                              <div className="flex items-center justify-between gap-3">
                                <span>First-time setup?</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    clearCredentials();
                                    setSelectedRole(null);
                                    setShowBootstrapRegister(true);
                                  }}
                                  className="font-semibold text-[#0F172A] hover:underline underline-offset-4 whitespace-nowrap cursor-pointer"
                                >
                                  Register Super Admin
                                </button>
                              </div>
                            ) : (
                              <p className="text-[11.5px] text-[#64748B] text-center leading-relaxed">
                                Admin accounts are created exclusively by the Super Admin. Public
                                registration is disabled.
                              </p>
                            )}
                          </div>
                        </>
                      )}

                      {/* SUB-VIEW B: Authorized Teacher / Student Sign Up (no unrestricted public registration) */}
                      {subView === 'signup' && activeSignUp && (selectedRole === 'teacher' || selectedRole === 'student') && (
                        <div className="space-y-5">
                          <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#334155] leading-relaxed">
                            {activeSignUp.policy}
                          </div>

                          <ol className="space-y-3.5">
                            {activeSignUp.steps.map((step) => (
                              <li key={step.num} className="flex items-start gap-3">
                                <span
                                  className={`text-xs font-semibold tabular-nums mt-0.5 shrink-0 ${activeRoleMeta.iconClass}`}
                                >
                                  {step.num}.
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-[#0F172A]">
                                    {step.title}
                                  </p>
                                  <p className="text-xs text-[#475569] leading-relaxed mt-0.5">
                                    {step.detail}
                                  </p>
                                </div>
                              </li>
                            ))}
                          </ol>

                          <div className="space-y-2.5 pt-2">
                            <button
                              type="button"
                              onClick={() => handleGoogleSignIn(selectedRole)}
                              disabled={loading}
                              className="w-full h-11 px-4 rounded-xl border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-sm font-medium text-[#0F172A] flex items-center justify-center gap-2.5 transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer"
                            >
                              <GoogleGlyph />
                              <span>
                                {loading ? 'Verifying...' : 'Activate Pre-Registered Gmail'}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={() => handleOpenSubView('login')}
                              className={`w-full h-11 px-5 rounded-xl text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer ${activeRoleMeta.ctaClass}`}
                            >
                              Have Credentials? Go to {activeRoleMeta.label} Login
                            </button>
                          </div>

                          <div className="pt-4 border-t border-[#F1F5F9] flex items-center justify-between text-xs text-[#64748B]">
                            <span>Lost your password?</span>
                            <button
                              type="button"
                              onClick={() => {
                                handleOpenSubView('reset');
                                setResetStage('confirm');
                              }}
                              className={`font-semibold hover:underline underline-offset-4 whitespace-nowrap cursor-pointer ${activeRoleMeta.linkClass}`}
                            >
                              Enter a reset code
                            </button>
                          </div>
                        </div>
                      )}

                      {/* SUB-VIEW C: Password Reset */}
                      {subView === 'reset' && (
                        <form onSubmit={handleResetSubmit} className="space-y-4">
                          <div>
                            <label
                              htmlFor="reset-email"
                              className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                            >
                              Email Address
                            </label>
                            <div className="relative">
                              <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                id="reset-email"
                                type="email"
                                required
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder={activeRoleMeta.emailPlaceholder}
                                className={`w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] border border-[#CBD5E1] rounded-xl focus:outline-none transition-colors ${activeRoleMeta.focusClass}`}
                              />
                            </div>
                          </div>

                          {resetStage === 'confirm' && (
                            <>
                              <div>
                                <label
                                  htmlFor="reset-code"
                                  className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                                >
                                  Admin-Issued Reset Code
                                </label>
                                <div className="relative">
                                  <KeyRound className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                  <input
                                    id="reset-code"
                                    type="text"
                                    required
                                    value={resetCode}
                                    onChange={(e) => setResetCode(e.target.value.toUpperCase())}
                                    placeholder="8-character code"
                                    className={`w-full h-11 pl-10 pr-3.5 text-sm font-mono uppercase text-[#0F172A] placeholder:text-[#94A3B8] border border-[#CBD5E1] rounded-xl focus:outline-none transition-colors ${activeRoleMeta.focusClass}`}
                                  />
                                </div>
                              </div>
                              <div>
                                <label
                                  htmlFor="reset-new-password"
                                  className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                                >
                                  New Password
                                </label>
                                <div className="relative">
                                  <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                  <input
                                    id="reset-new-password"
                                    type="password"
                                    required
                                    minLength={6}
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    placeholder="Minimum 6 characters"
                                    className={`w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] border border-[#CBD5E1] rounded-xl focus:outline-none transition-colors ${activeRoleMeta.focusClass}`}
                                  />
                                </div>
                              </div>
                            </>
                          )}

                          <button
                            type="submit"
                            disabled={loading}
                            className={`w-full h-11 px-5 rounded-xl text-white text-sm font-semibold transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer ${activeRoleMeta.ctaClass}`}
                          >
                            {loading
                              ? 'Processing...'
                              : resetStage === 'request'
                                ? 'Request Reset Code'
                                : 'Confirm New Password'}
                          </button>

                          {resetStage === 'request' && (
                            <button
                              type="button"
                              onClick={() => setResetStage('confirm')}
                              className="w-full py-1 text-xs font-medium text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer"
                            >
                              Already have a reset code? Enter it
                            </button>
                          )}
                        </form>
                      )}
                    </div>
                  </section>
                )}

                {/* VIEW 3: One-Time First Super Admin Registration (ONLY when DB has zero users) */}
                {showBootstrapRegister && registrationOpen && (
                  <section aria-labelledby="bootstrap-heading">
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-6 sm:p-8 shadow-xs">
                      <div className="flex items-start gap-3.5 mb-6">
                        <div className="w-11 h-11 rounded-xl bg-[#F1F5F9] border border-[#CBD5E1] flex items-center justify-center shrink-0">
                          <ShieldCheck className="w-5 h-5 text-[#0F172A]" />
                        </div>
                        <div>
                          <h1
                            id="bootstrap-heading"
                            className="font-display text-xl font-bold tracking-tight text-[#0F172A]"
                          >
                            Create Super Admin Account
                          </h1>
                          <p className="mt-1 text-xs text-[#475569] leading-relaxed">
                            No users exist yet. The first registered account becomes the permanent
                            Super Admin, and public registration closes automatically afterward.
                          </p>
                        </div>
                      </div>

                      {error && (
                        <div
                          role="alert"
                          className="mb-5 p-3.5 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700 flex items-start gap-2.5"
                        >
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                          <span>{error}</span>
                        </div>
                      )}

                      <form onSubmit={handleBootstrapRegister} className="space-y-4">
                        <div>
                          <label
                            htmlFor="bootstrap-org"
                            className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                          >
                            School / Organization Name
                          </label>
                          <input
                            id="bootstrap-org"
                            type="text"
                            required
                            value={orgName}
                            onChange={(e) => setOrgName(e.target.value)}
                            className="w-full h-11 px-3.5 text-sm text-[#0F172A] border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="bootstrap-name"
                            className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                          >
                            Full Name
                          </label>
                          <div className="relative">
                            <User className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="bootstrap-name"
                              type="text"
                              required
                              value={fullName}
                              onChange={(e) => setFullName(e.target.value)}
                              placeholder="Full name"
                              className="w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15"
                            />
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="bootstrap-email"
                            className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                          >
                            Email Address
                          </label>
                          <div className="relative">
                            <Mail className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="bootstrap-email"
                              type="email"
                              required
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              placeholder="admin@gmail.com"
                              className="w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15"
                            />
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="bootstrap-password"
                            className="block text-xs font-semibold text-[#1E293B] mb-1.5"
                          >
                            Password
                          </label>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              id="bootstrap-password"
                              type="password"
                              required
                              minLength={6}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              placeholder="Minimum 6 characters"
                              className="w-full h-11 pl-10 pr-3.5 text-sm text-[#0F172A] border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15"
                            />
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={loading}
                          className="w-full h-11 px-5 rounded-xl bg-[#0F172A] hover:bg-[#1E293B] text-white text-sm font-semibold transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer"
                        >
                          {loading ? 'Creating Super Admin...' : 'Register as Super Admin'}
                        </button>
                      </form>

                      <div className="relative my-5" aria-hidden="true">
                        <div className="absolute inset-0 flex items-center">
                          <div className="w-full border-t border-[#E2E8F0]" />
                        </div>
                        <div className="relative flex justify-center text-xs">
                          <span className="bg-white px-3 text-[#64748B]">or</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleGoogleSignIn('admin')}
                        disabled={loading}
                        className="w-full h-11 px-4 rounded-xl border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-sm font-medium text-[#0F172A] flex items-center justify-center gap-2.5 transition-colors disabled:opacity-55 whitespace-nowrap cursor-pointer"
                      >
                        <GoogleGlyph />
                        <span>Continue with Google</span>
                      </button>

                      <div className="mt-6 pt-5 border-t border-[#F1F5F9] flex items-center justify-between text-xs text-[#475569]">
                        <span>Already have an account?</span>
                        <button
                          type="button"
                          onClick={handleBackToRoles}
                          className="font-semibold text-[#0F172A] hover:underline underline-offset-4 whitespace-nowrap cursor-pointer"
                        >
                          Sign in
                        </button>
                      </div>
                    </div>
                  </section>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Quiet bottom footer */}
          <footer className="pt-4 text-center lg:text-left flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#64748B]">
            <span>{branding.websiteName}</span>
            <span>
              {registrationOpen
                ? 'One-time workspace initialization'
                : 'Public registration is disabled · Contact your administrator for access'}
            </span>
          </footer>
        </main>
      </div>
    </MotionConfig>
  );
};
