import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, Printer, QrCode, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { BrandMark, useBranding } from '../lib/branding.tsx';

interface QrPassModalProps {
  title: string;
  subtitle: string;
  tokenValue: string;
  status?: string;
  studentId?: number;
  canManage?: boolean;
  onClose: () => void;
  onPassChanged?: (newToken: string, newStatus: string) => void;
}

export const QrPassModal: React.FC<QrPassModalProps> = ({
  title,
  subtitle,
  tokenValue,
  status = 'active',
  studentId,
  canManage = false,
  onClose,
  onPassChanged,
}) => {
  const { branding } = useBranding();
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [currentToken, setCurrentToken] = useState(tokenValue);
  const [currentStatus, setCurrentStatus] = useState(status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrentToken(tokenValue);
    setCurrentStatus(status);
  }, [tokenValue, status]);

  useEffect(() => {
    if (!currentToken) return;
    QRCode.toDataURL(currentToken, {
      width: 280,
      margin: 2,
      color: { dark: '#263247', light: '#FFFFFF' },
    })
      .then(setQrDataUrl)
      .catch(() => setError('Failed to render QR code'));
  }, [currentToken]);

  const handleDownload = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `${title.replace(/\s+/g, '_').toLowerCase()}_qr_pass.png`;
    a.click();
  };

  const handlePrint = () => {
    window.print();
  };

  const handleRegenerate = async () => {
    if (!studentId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ qrPass: { tokenValue: string; status: string } }>(
        `/api/students/${studentId}/qr-pass/regenerate`,
        { method: 'POST' }
      );
      setCurrentToken(res.qrPass.tokenValue);
      setCurrentStatus(res.qrPass.status);
      if (onPassChanged) onPassChanged(res.qrPass.tokenValue, res.qrPass.status);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate QR pass');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    if (!studentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/students/${studentId}/qr-pass/revoke`, { method: 'POST' });
      setCurrentStatus('revoked');
      if (onPassChanged) onPassChanged(currentToken, 'revoked');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke QR pass');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="dp-card w-full max-w-sm p-5">
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-[#263247]">{title}</h3>
              <p className="text-xs text-[#64748B] mt-0.5">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF] no-print"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mb-3 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="border border-[#E5ECF8] rounded-2xl p-5 flex flex-col items-center bg-gradient-to-b from-[#F8FAFF] to-white">
          <div className="flex items-center gap-2 mb-3.5 max-w-full">
            <BrandMark size="sm" />
            <span className="font-display text-xs font-bold text-[#263247] truncate">
              {branding.instituteName}
            </span>
          </div>
          {currentStatus === 'revoked' ? (
            <div className="py-10 text-center">
              <ShieldAlert className="w-8 h-8 text-[#D64B4B] mx-auto mb-2" />
              <div className="text-sm font-semibold text-[#263247]">QR Pass Revoked</div>
              <p className="text-xs text-[#64748B] mt-1">
                Regenerate a new pass token to reactivate attendance scanning.
              </p>
            </div>
          ) : qrDataUrl ? (
            <div className="p-2 bg-white rounded-2xl border border-[#E5ECF8] shadow-xs">
              <img
                src={qrDataUrl}
                alt={`QR Pass for ${title}`}
                className="w-48 h-48 object-contain"
              />
            </div>
          ) : (
            <div className="w-48 h-48 flex items-center justify-center text-xs text-[#94A3B8]">
              Generating QR...
            </div>
          )}

          <div className="mt-3 text-center">
            <div className="text-[11px] font-mono text-[#5B8DEF] break-all">{currentToken}</div>
            <div className="text-[11px] text-[#94A3B8] mt-1">
              Opaque pass identifier · No personal details encoded
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2 no-print">
          {currentStatus === 'active' && (
            <>
              <button
                type="button"
                onClick={handleDownload}
                className="flex-1 h-9 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Download</span>
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex-1 h-9 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center justify-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5 text-[#A78BFA]" />
                <span>Print</span>
              </button>
            </>
          )}
        </div>

        {canManage && studentId && (
          <div className="mt-2.5 pt-2.5 border-t border-[#EDF2FC] flex gap-2 no-print">
            <button
              type="button"
              disabled={busy}
              onClick={handleRegenerate}
              className="flex-1 h-8.5 px-3 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{currentStatus === 'revoked' ? 'Issue New Pass' : 'Regenerate'}</span>
            </button>
            {currentStatus === 'active' && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRevoke}
                className="h-8.5 px-3 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-xs font-medium disabled:opacity-50"
              >
                Revoke
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
