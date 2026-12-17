import React, { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  Share2,
  ShieldAlert,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { useBranding } from '../lib/branding.tsx';
import type { GeneratedAdminCredentials } from '../types.ts';

interface AdminCredentialsModalProps {
  credentials: GeneratedAdminCredentials;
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

export const AdminCredentialsModal: React.FC<AdminCredentialsModalProps> = ({
  credentials,
  onClose,
}) => {
  const { branding } = useBranding();
  const [showPassword, setShowPassword] = useState(true);
  const [showCode, setShowCode] = useState(true);
  const [copiedKey, setCopiedKey] = useState<
    'gmail' | 'password' | 'code' | 'all' | 'share' | null
  >(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isReset = credentials.mode === 'reset';

  const messageLines = [
    `${branding.websiteName} Admin Login Credentials`,
    `Admin Name: ${credentials.adminName}`,
    `Gmail Login ID: ${credentials.loginId}`,
  ];
  if (credentials.password) {
    messageLines.push(`Password: ${credentials.password}`);
  }
  if (credentials.loginCode) {
    messageLines.push(`Unique Login Code: ${credentials.loginCode}`);
  }
  messageLines.push(
    '',
    'To sign in, enter your Gmail address, password, and unique login verification code. Keep these credentials strictly confidential.'
  );
  const formattedMessage = messageLines.join('\n');

  const mailtoHref = `mailto:${encodeURIComponent(credentials.loginId)}?subject=${encodeURIComponent(
    isReset
      ? `Your Updated ${branding.websiteName} Admin Login Credentials`
      : `Your ${branding.websiteName} Admin Login Credentials`
  )}&body=${encodeURIComponent(formattedMessage)}`;

  const markCopied = (
    key: 'gmail' | 'password' | 'code' | 'all' | 'share',
    message: string
  ) => {
    setCopiedKey(key);
    setFeedback(message);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2200);
  };

  const handleCopy = async (
    key: 'gmail' | 'password' | 'code' | 'all',
    value: string,
    label: string
  ) => {
    const ok = await copyTextSafely(value);
    if (ok) {
      markCopied(key, `${label} copied to clipboard.`);
    } else {
      setFeedback(`Unable to access clipboard. Please select and copy the ${label.toLowerCase()} manually.`);
    }
  };

  const handleShare = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${branding.websiteName} Admin Credentials — ${credentials.adminName}`,
          text: formattedMessage,
        });
        markCopied('share', 'Credentials shared.');
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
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
        aria-labelledby="admin-credentials-title"
        className="dp-card w-full max-w-md p-5 my-auto space-y-4"
      >
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#EDF2FC]">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3
                id="admin-credentials-title"
                className="font-display text-base font-bold text-[#263247] leading-tight"
              >
                {isReset ? 'Admin Credentials Updated' : 'Admin Account Created'}
              </h3>
              <p className="text-[11.5px] text-[#64748B] mt-0.5 leading-snug">
                {isReset
                  ? 'Credentials were updated and any previous active sessions for this Admin were signed out.'
                  : 'Share these credentials securely with the new Admin. All three are required to sign in.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F8FAFF] hover:text-[#263247]"
            aria-label="Close credentials dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          {/* Admin Name */}
          <div className="p-3 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8]">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748B] mb-0.5">
              <User className="w-3.5 h-3.5 text-[#5B8DEF]" />
              <span>Admin Name</span>
            </div>
            <div className="text-sm font-semibold text-[#263247]">{credentials.adminName}</div>
          </div>

          {/* Gmail Login ID */}
          <div className="p-3 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8]">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748B]">
                <Mail className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Gmail Login ID</span>
              </span>
              <button
                type="button"
                onClick={() => handleCopy('gmail', credentials.loginId, 'Gmail Login ID')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-[#5B8DEF] hover:bg-[#5B8DEF]/10 transition-colors"
              >
                {copiedKey === 'gmail' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'gmail' ? 'Copied' : 'Copy Gmail'}</span>
              </button>
            </div>
            <div className="text-sm font-mono font-medium text-[#263247] break-all select-all">
              {credentials.loginId}
            </div>
          </div>

          {/* Password */}
          {credentials.password && (
            <div className="p-3 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8]">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748B]">
                  <Lock className="w-3.5 h-3.5 text-[#55BFA5]" />
                  <span>Password</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="p-1 rounded-md text-[#64748B] hover:bg-[#EDF2FC] hover:text-[#263247]"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy('password', credentials.password!, 'Password')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-[#5B8DEF] hover:bg-[#5B8DEF]/10 transition-colors"
                  >
                    {copiedKey === 'password' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'password' ? 'Copied' : 'Copy Password'}</span>
                  </button>
                </div>
              </div>
              <div className="text-sm font-mono font-semibold text-[#263247] break-all select-all">
                {showPassword ? credentials.password : '••••••••••••••'}
              </div>
            </div>
          )}

          {/* Unique Login Verification Code */}
          {credentials.loginCode && (
            <div className="p-3 rounded-xl bg-[#F8FAFF] border border-[#A78BFA]/35">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#5B41B8]">
                  <KeyRound className="w-3.5 h-3.5 text-[#7C5CE6]" />
                  <span>Unique Login Verification Code</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowCode((prev) => !prev)}
                    className="p-1 rounded-md text-[#64748B] hover:bg-[#EDF2FC] hover:text-[#263247]"
                    aria-label={showCode ? 'Hide login code' : 'Show login code'}
                  >
                    {showCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('code', credentials.loginCode!, 'Login verification code')
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold text-[#7C5CE6] hover:bg-[#A78BFA]/15 transition-colors"
                  >
                    {copiedKey === 'code' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedKey === 'code' ? 'Copied' : 'Copy Code'}</span>
                  </button>
                </div>
              </div>
              <div className="text-base font-mono font-bold tracking-wider text-[#263247] break-all select-all">
                {showCode ? credentials.loginCode : '•••-••••-••••'}
              </div>
            </div>
          )}
        </div>

        <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/90 flex items-start gap-2 text-[11px] text-amber-800 leading-snug">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Save or send these credentials now. For security, passwords and unique login codes are
            encrypted in the database and cannot be viewed again after closing this window.
          </span>
        </div>

        {feedback && (
          <div className="text-[11.5px] font-medium text-[#236B59] bg-[#55BFA5]/12 border border-[#55BFA5]/35 rounded-xl px-3 py-2 text-center">
            {feedback}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => handleCopy('all', formattedMessage, 'All credentials')}
            className="sm:col-span-2 h-9.5 px-3 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors shadow-xs"
          >
            {copiedKey === 'all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedKey === 'all' ? 'Copied All' : 'Copy All Credentials'}</span>
          </button>
          <button
            type="button"
            onClick={handleShare}
            className="h-9.5 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247] text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
          >
            <Share2 className="w-3.5 h-3.5 text-[#5B8DEF]" />
            <span>Share</span>
          </button>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-[#EDF2FC]">
          <a
            href={mailtoHref}
            className="text-xs font-medium text-[#5B8DEF] hover:underline inline-flex items-center gap-1.5"
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Draft Email</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            className="h-8.5 px-4 rounded-xl bg-[#F1F5FF] hover:bg-[#E5ECF8] text-xs font-semibold text-[#263247] transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
