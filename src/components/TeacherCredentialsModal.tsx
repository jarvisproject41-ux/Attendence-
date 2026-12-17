import React, { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Share2,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { useBranding } from '../lib/branding.tsx';
import type { GeneratedTeacherCredentials } from '../types.ts';

interface TeacherCredentialsModalProps {
  credentials: GeneratedTeacherCredentials;
  onClose: () => void;
}

async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.className = 'fixed -left-[9999px] top-0 opacity-0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const TeacherCredentialsModal: React.FC<TeacherCredentialsModalProps> = ({
  credentials,
  onClose,
}) => {
  const { branding } = useBranding();
  const [showPassword, setShowPassword] = useState(true);
  const [copiedKey, setCopiedKey] = useState<'gmail' | 'password' | 'all' | 'share' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isReset = credentials.mode === 'reset';

  const formattedMessage = [
    `${branding.websiteName} Teacher Login Credentials`,
    `Teacher Name: ${credentials.teacherName}`,
    `Gmail Login ID: ${credentials.loginId}`,
    `Password: ${credentials.password}`,
    '',
    'Please sign in with your registered Gmail address and password to access your Teacher Dashboard, and keep these credentials private.',
  ].join('\n');

  const mailtoHref = `mailto:${encodeURIComponent(credentials.loginId)}?subject=${encodeURIComponent(
    isReset
      ? `Your Updated ${branding.websiteName} Teacher Login Password`
      : `Your ${branding.websiteName} Teacher Login Credentials`
  )}&body=${encodeURIComponent(formattedMessage)}`;

  const markCopied = (key: 'gmail' | 'password' | 'all' | 'share', message: string) => {
    setCopiedKey(key);
    setFeedback(message);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2200);
  };

  const handleCopyGmail = async () => {
    const ok = await copyTextSafely(credentials.loginId);
    if (ok) {
      markCopied('gmail', 'Gmail Login ID copied to clipboard.');
    } else {
      setFeedback('Unable to access clipboard. Please select and copy the Gmail address manually.');
    }
  };

  const handleCopyPassword = async () => {
    const ok = await copyTextSafely(credentials.password);
    if (ok) {
      markCopied('password', 'Password copied to clipboard.');
    } else {
      setFeedback('Unable to access clipboard. Please select and copy the password manually.');
    }
  };

  const handleCopyAll = async () => {
    const ok = await copyTextSafely(formattedMessage);
    if (ok) {
      markCopied('all', 'All credentials copied to clipboard.');
    } else {
      setFeedback('Unable to access clipboard. Please copy the credentials manually.');
    }
  };

  const handleShare = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${branding.websiteName} Login — ${credentials.teacherName}`,
          text: formattedMessage,
        });
        markCopied('share', 'Credentials shared.');
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // fall back to clipboard copy if share is blocked in iframe
      }
    }
    const ok = await copyTextSafely(formattedMessage);
    if (ok) {
      markCopied('share', 'Shareable credentials message copied to clipboard.');
    } else {
      setFeedback('Sharing is unavailable here. Use the Email button or copy manually.');
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-[#263247]/45 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="teacher-credentials-title"
        className="dp-card w-full max-w-md p-5 my-auto space-y-4"
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#EDF2FC]">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#55BFA5]/15 text-[#2F846F] flex items-center justify-center shrink-0">
              <KeyRound className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3
                id="teacher-credentials-title"
                className="font-display text-base font-bold text-[#263247] leading-tight"
              >
                {isReset ? 'New Teacher Password Generated' : 'Teacher Account Created'}
              </h3>
              <p className="text-[11.5px] text-[#64748B] mt-0.5 leading-snug">
                {isReset
                  ? 'The password has been updated and older active sessions were signed out.'
                  : 'Login credentials were generated automatically and linked to this teacher.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close credentials dialog"
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 rounded-xl border border-[#F4CE62]/60 bg-[#F4CE62]/15 text-[11.5px] text-[#7A5B09] flex items-start gap-2 leading-snug">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#9F7A14]" />
          <span>
            <strong className="font-semibold">Shown once only.</strong> Copy or share these
            credentials with the teacher now. For security, passwords are stored encrypted and
            cannot be viewed again after closing this window.
          </span>
        </div>

        <div className="space-y-3">
          {/* Teacher Name */}
          <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70">
            <div className="text-[11px] font-medium text-[#64748B] flex items-center gap-1.5 mb-1">
              <User className="w-3 h-3 text-[#5B8DEF]" />
              <span>Teacher Name</span>
            </div>
            <div className="text-sm font-semibold text-[#263247] break-words">
              {credentials.teacherName}
            </div>
          </div>

          {/* Gmail Login ID */}
          <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11px] font-medium text-[#64748B] flex items-center gap-1.5">
                <Mail className="w-3 h-3 text-[#5B8DEF]" />
                <span>Gmail Login ID</span>
              </span>
              <button
                type="button"
                onClick={handleCopyGmail}
                className="text-[11px] font-semibold text-[#5B8DEF] hover:text-[#4A7CE0] inline-flex items-center gap-1"
              >
                {copiedKey === 'gmail' ? (
                  <>
                    <Check className="w-3 h-3 text-[#379E85]" />
                    <span className="text-[#379E85]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy Gmail</span>
                  </>
                )}
              </button>
            </div>
            <div className="text-sm font-mono font-semibold text-[#263247] break-all select-all">
              {credentials.loginId}
            </div>
          </div>

          {/* Generated Password */}
          <div className="p-3 rounded-xl border border-[#DCE5F5] bg-white">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[11px] font-medium text-[#64748B] flex items-center gap-1.5">
                <KeyRound className="w-3 h-3 text-[#55BFA5]" />
                <span>Generated Password</span>
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="text-[11px] font-medium text-[#64748B] hover:text-[#263247] inline-flex items-center gap-1"
                >
                  {showPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>{showPassword ? 'Hide' : 'Show'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyPassword}
                  className="text-[11px] font-semibold text-[#5B8DEF] hover:text-[#4A7CE0] inline-flex items-center gap-1"
                >
                  {copiedKey === 'password' ? (
                    <>
                      <Check className="w-3 h-3 text-[#379E85]" />
                      <span className="text-[#379E85]">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy Password</span>
                    </>
                  )}
                </button>
              </div>
            </div>
            <div className="text-base font-mono font-bold tracking-wider text-[#263247] break-all select-all">
              {showPassword ? credentials.password : '••••••••••••'}
            </div>
          </div>
        </div>

        {feedback && (
          <div className="px-3 py-2 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/12 text-[11.5px] text-[#236B59]">
            {feedback}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleCopyAll}
            className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-semibold text-[#263247] inline-flex items-center justify-center gap-1.5"
          >
            {copiedKey === 'all' ? (
              <Check className="w-3.5 h-3.5 text-[#379E85]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#5B8DEF]" />
            )}
            <span>Copy All Credentials</span>
          </button>
          <button
            type="button"
            onClick={handleShare}
            className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-semibold text-[#263247] inline-flex items-center justify-center gap-1.5"
          >
            {copiedKey === 'share' ? (
              <Check className="w-3.5 h-3.5 text-[#379E85]" />
            ) : (
              <Share2 className="w-3.5 h-3.5 text-[#55BFA5]" />
            )}
            <span>Share Credentials</span>
          </button>
        </div>

        <div className="pt-2 border-t border-[#EDF2FC] flex items-center justify-between gap-2">
          <a
            href={mailtoHref}
            className="h-9 px-3 rounded-xl text-xs font-medium text-[#5B8DEF] hover:bg-[#F8FAFF] inline-flex items-center gap-1.5"
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Open in Email</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold shadow-xs"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
