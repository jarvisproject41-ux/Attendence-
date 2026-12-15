import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  Check,
  CreditCard,
  LogOut,
  RefreshCw,
  ScanLine,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AttendanceRow, SmsDispatchOutcome } from '../types.ts';

export interface ScanCompletionFeedback {
  action: 'check_in' | 'check_out' | 'rejected';
  studentName: string;
  smsOutcome?: SmsDispatchOutcome | null;
}

interface VerifiedStudentPayload {
  scanAction?: 'check_in' | 'check_out';
  qrPassId: number;
  qrToken?: string;
  attendanceDate: string;
  checkInTime?: string | null;
  student: {
    id: number;
    studentCode: string;
    fullName: string;
    rollNumber: string;
    classId: number;
    className: string;
    divisionId: number;
    divisionName: string;
    admissionNumber: string;
  };
  hasRegisteredPhoto: boolean;
  registeredPhotoData: string | null;
}

interface PhotoVerificationModalProps {
  attendanceDate: string;
  classStudents: AttendanceRow[];
  initialStudentForManual?: AttendanceRow | null;
  canConfirmVerify?: boolean;
  canScanQr?: boolean;
  onClose: () => void;
  onCompleted: (feedback?: ScanCompletionFeedback) => void;
}

export const PhotoVerificationModal: React.FC<PhotoVerificationModalProps> = ({
  attendanceDate,
  classStudents,
  initialStudentForManual,
  canConfirmVerify = true,
  canScanQr = true,
  onClose,
  onCompleted,
}) => {
  const [step, setStep] = useState<'scan' | 'capture' | 'verify' | 'manual_id' | 'checkout'>(
    initialStudentForManual ? 'manual_id' : 'scan'
  );
  const [verifiedData, setVerifiedData] = useState<VerifiedStudentPayload | null>(
    initialStudentForManual
      ? {
          qrPassId: 0,
          attendanceDate,
          student: {
            id: initialStudentForManual.studentId,
            studentCode: initialStudentForManual.studentCode,
            fullName: initialStudentForManual.fullName,
            rollNumber: initialStudentForManual.rollNumber,
            classId: 0,
            className: '',
            divisionId: 0,
            divisionName: initialStudentForManual.divisionName,
            admissionNumber: '',
          },
          hasRegisteredPhoto: initialStudentForManual.hasPhoto,
          registeredPhotoData: initialStudentForManual.photoPreview,
        }
      : null
  );

  const [manualToken, setManualToken] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [livePhotoData, setLivePhotoData] = useState<string | null>(null);
  const [rejectionMode, setRejectionMode] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [idDocType, setIdDocType] = useState('School ID Card');
  const [manualReason, setManualReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowClock, setNowClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const id = setInterval(() => {
      setNowClock(
        new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      );
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const verifyQrToken = useCallback(
    async (token: string) => {
      const trimmed = token.trim();
      if (!trimmed) return;
      setBusy(true);
      setError(null);
      try {
        const res = await apiRequest<VerifiedStudentPayload>('/api/attendance/qr/verify', {
          method: 'POST',
          body: JSON.stringify({ token: trimmed, attendanceDate }),
        });
        stopCamera();
        setVerifiedData({
          ...res,
          qrToken: res.qrToken || trimmed,
        });
        setLivePhotoData(null);
        setRejectionMode(false);
        setRejectionReason('');
        if (res.scanAction === 'check_out') {
          setStep('checkout');
        } else {
          setFacingMode('user');
          setStep('capture');
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'QR pass verification failed');
      } finally {
        setBusy(false);
      }
    },
    [attendanceDate, stopCamera]
  );

  useEffect(() => {
    if (step !== 'scan' && (step !== 'capture' || livePhotoData)) {
      stopCamera();
      return;
    }

    let cancelled = false;
    setCameraError(null);

    async function startStream() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera API unavailable in this browser context. Use photo/QR upload or Manual ID verification below.'
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: step === 'scan' ? 'environment' : facingMode } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        if (step === 'scan') {
          const tick = () => {
            if (cancelled) return;
            const video = videoRef.current;
            const canvas = canvasRef.current;
            if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const code = jsQR(imgData.data, imgData.width, imgData.height, {
                  inversionAttempts: 'dontInvert',
                });
                if (code && code.data) {
                  verifyQrToken(code.data);
                  return;
                }
              }
            }
            rafRef.current = requestAnimationFrame(tick);
          };
          rafRef.current = requestAnimationFrame(tick);
        }
      } catch {
        setCameraError(
          'Camera permission denied or camera unavailable. You can upload an image or use Manual ID verification.'
        );
      }
    }

    startStream();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [step, facingMode, livePhotoData, stopCamera, verifyQrToken]);

  const handleQrImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(imageData.data, imageData.width, imageData.height);
        if (code && code.data) {
          verifyQrToken(code.data);
        } else {
          setError('No valid QR code found in the uploaded image.');
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleCaptureLivePhoto = () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;
    const canvas = document.createElement('canvas');
    const targetWidth = 480;
    const ratio = video.videoHeight / (video.videoWidth || 1);
    canvas.width = targetWidth;
    canvas.height = Math.round(targetWidth * ratio) || 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopCamera();
    setLivePhotoData(dataUrl);
  };

  const handleUploadLivePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      stopCamera();
      setLivePhotoData(String(reader.result));
    };
    reader.readAsDataURL(file);
  };

  const handleConfirmOrReject = async (result: 'confirmed' | 'rejected') => {
    if (!verifiedData || !livePhotoData) return;
    if (!canConfirmVerify) {
      setError('Photo verification confirmation permission is disabled for your teacher account.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ smsOutcome?: SmsDispatchOutcome | null }>(
        '/api/attendance/verify-photo',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId: verifiedData.student.id,
            qrPassId: verifiedData.qrPassId || null,
            attendanceDate,
            livePhotoData,
            result,
            rejectionReason: result === 'rejected' ? rejectionReason : undefined,
          }),
        }
      );
      onCompleted({
        action: result === 'confirmed' ? 'check_in' : 'rejected',
        studentName: verifiedData.student.fullName,
        smsOutcome: result === 'confirmed' ? res.smsOutcome || null : null,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save verification result');
    } finally {
      setBusy(false);
    }
  };

  const handleManualIdSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifiedData) return;
    if (!canConfirmVerify) {
      setError('Manual ID verification permission is disabled for your teacher account.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ smsOutcome?: SmsDispatchOutcome | null }>(
        '/api/attendance/manual-id-verify',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId: verifiedData.student.id,
            attendanceDate,
            idDocumentType: idDocType,
            reason: manualReason,
          }),
        }
      );
      onCompleted({
        action: 'check_in',
        studentName: verifiedData.student.fullName,
        smsOutcome: res.smsOutcome || null,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record manual ID verification');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmQrCheckOut = async () => {
    if (!verifiedData) return;
    if (!canScanQr) {
      setError('QR scanning permission is disabled for your teacher account.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ smsOutcome?: SmsDispatchOutcome | null }>(
        '/api/attendance/checkout',
        {
          method: 'POST',
          body: JSON.stringify({
            studentId: verifiedData.student.id,
            qrToken: verifiedData.qrToken,
            attendanceDate,
            method: 'qr_pass',
          }),
        }
      );
      onCompleted({
        action: 'check_out',
        studentName: verifiedData.student.fullName,
        smsOutcome: res.smsOutcome || null,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record QR check-out');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-2xl p-5 my-auto">
        <div className="flex items-start justify-between pb-3 border-b border-[#EDF2FC]">
          <div>
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center">
                <ScanLine className="w-4 h-4" />
              </div>
              <h3 className="font-display text-base font-bold text-[#263247]">
                {step === 'scan' && 'Step 1: Scan Student QR Pass (Entry or Exit)'}
                {step === 'capture' && 'Step 2: Capture Live Student Photograph'}
                {step === 'verify' && 'Step 3: Side-by-Side Visual Photo Verification'}
                {step === 'manual_id' && 'Manual Student ID Card Verification'}
                {step === 'checkout' && 'Confirm Student Exit & Check-out'}
              </h3>
            </div>
            <p className="text-xs text-[#64748B] mt-1">
              {step === 'scan' &&
                'Scan a student QR pass for entry check-in or exit check-out. Parent SMS is triggered automatically after confirmation.'}
              {step === 'capture' &&
                'Take a live photograph of the person currently presenting the QR pass.'}
              {step === 'verify' &&
                'Visually compare the registered photo (left) with the live photo (right) before marking Present.'}
              {step === 'manual_id' &&
                'Inspect the student physical school ID card and confirm identity manually.'}
              {step === 'checkout' &&
                'Verify the departing student and confirm exit to record check-out and send the parent departure message.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!canConfirmVerify && (
          <div className="mt-3 p-3 rounded-xl border border-[#F4CE62]/60 bg-[#F4CE62]/15 text-xs text-[#8A6709]">
            Manual photo/ID verification permission is disabled for your account. Contact an
            Administrator to enable verification actions.
          </div>
        )}

        {error && (
          <div className="mt-3 p-3 rounded-xl border border-red-200 bg-red-50 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* STEP 1: QR SCANNER */}
        {step === 'scan' && (
          <div className="mt-4 space-y-4">
            <div className="relative bg-[#F1F5FF] border border-[#DCE5F5] rounded-2xl overflow-hidden aspect-[4/3] max-h-[300px] mx-auto flex items-center justify-center">
              {cameraError ? (
                <div className="p-6 text-center max-w-xs">
                  <Camera className="w-7 h-7 text-[#5B8DEF] mx-auto mb-2" />
                  <p className="text-xs text-[#64748B]">{cameraError}</p>
                </div>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    <div className="w-44 h-44 border-2 border-[#5B8DEF] rounded-2xl shadow-sm" />
                  </div>
                </>
              )}
              <canvas ref={canvasRef} className="hidden" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  verifyQrToken(manualToken);
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="Enter or paste QR pass token..."
                  className="flex-1 h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
                <button
                  type="submit"
                  disabled={busy || !manualToken.trim()}
                  className="h-9 px-3.5 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold hover:bg-[#4A7CE0] disabled:opacity-50"
                >
                  Verify
                </button>
              </form>

              <label className="h-9 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center justify-center gap-2 cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Scan QR from Image File</span>
                <input type="file" accept="image/*" onChange={handleQrImageUpload} className="hidden" />
              </label>
            </div>

            {classStudents.some((s) => s.qrToken) && (
              <div className="pt-2 border-t border-[#EDF2FC] space-y-2.5">
                {classStudents.some((s) => s.qrToken && s.status !== 'present') && (
                  <div>
                    <label className="block text-[11px] text-[#64748B] mb-1.5">
                      Entry Scan (Not Checked In):
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {classStudents
                        .filter((s) => s.qrToken && s.status !== 'present')
                        .slice(0, 5)
                        .map((s) => (
                          <button
                            key={s.studentId}
                            type="button"
                            disabled={busy}
                            onClick={() => s.qrToken && verifyQrToken(s.qrToken)}
                            className="px-2.5 py-1 rounded-xl border border-[#DCE5F5] hover:border-[#5B8DEF] hover:bg-[#F8FAFF] text-xs text-[#263247] bg-white transition-colors"
                          >
                            {s.fullName} (Roll {s.rollNumber})
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                {classStudents.some((s) => s.qrToken && s.status === 'present' && !s.checkOutTime) && (
                  <div>
                    <label className="block text-[11px] text-[#6D4CD9] font-medium mb-1.5">
                      Exit Scan (Already in Class · Send Departure SMS):
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {classStudents
                        .filter((s) => s.qrToken && s.status === 'present' && !s.checkOutTime)
                        .slice(0, 5)
                        .map((s) => (
                          <button
                            key={s.studentId}
                            type="button"
                            disabled={busy}
                            onClick={() => s.qrToken && verifyQrToken(s.qrToken)}
                            className="px-2.5 py-1 rounded-xl border border-[#A78BFA]/45 hover:border-[#6D4CD9] hover:bg-[#A78BFA]/10 text-xs text-[#263247] bg-white transition-colors inline-flex items-center gap-1"
                          >
                            <LogOut className="w-3 h-3 text-[#6D4CD9]" />
                            <span>
                              {s.fullName} (Roll {s.rollNumber})
                            </span>
                          </button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* STEP 2: LIVE PHOTO CAPTURE */}
        {step === 'capture' && verifiedData && (
          <div className="mt-4 space-y-4">
            <div className="p-3.5 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[#263247]">
                  {verifiedData.student.fullName}
                </div>
                <div className="text-xs text-[#64748B] font-mono">
                  Roll {verifiedData.student.rollNumber} · {verifiedData.student.className} -{' '}
                  {verifiedData.student.divisionName}
                </div>
              </div>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-[#F4CE62]/25 text-[#8A6709]">
                Awaiting Live Photo
              </span>
            </div>

            {!verifiedData.hasRegisteredPhoto && (
              <div className="p-3 rounded-xl bg-[#F4CE62]/15 border border-[#F4CE62]/40 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[#9F7A14] shrink-0 mt-0.5" />
                <div className="text-xs text-[#263247]">
                  <span className="font-semibold">No registered photograph on file.</span> You may
                  proceed with Manual Student ID Card Verification instead.
                </div>
              </div>
            )}

            <div className="relative bg-[#F1F5FF] border border-[#DCE5F5] rounded-2xl overflow-hidden aspect-[4/3] max-h-[300px] mx-auto flex items-center justify-center">
              {livePhotoData ? (
                <img
                  src={livePhotoData}
                  alt="Captured live student"
                  className="w-full h-full object-cover"
                />
              ) : cameraError ? (
                <div className="p-6 text-center max-w-xs">
                  <Camera className="w-7 h-7 text-[#5B8DEF] mx-auto mb-2" />
                  <p className="text-xs text-[#64748B]">{cameraError}</p>
                </div>
              ) : (
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {!livePhotoData ? (
                <>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCaptureLivePhoto}
                      disabled={Boolean(cameraError)}
                      className="h-9 px-4 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold hover:bg-[#4A7CE0] flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Capture Live Photo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setFacingMode((m) => (m === 'user' ? 'environment' : 'user'))
                      }
                      className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF]"
                    >
                      Switch Camera
                    </button>
                    <label className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF] flex items-center gap-1.5 cursor-pointer">
                      <Upload className="w-3.5 h-3.5 text-[#5B8DEF]" />
                      <span>Upload Photo</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="user"
                        onChange={handleUploadLivePhoto}
                        className="hidden"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={!canConfirmVerify}
                    onClick={() => {
                      stopCamera();
                      setStep('manual_id');
                    }}
                    className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF] flex items-center gap-1.5 disabled:opacity-45"
                  >
                    <CreditCard className="w-3.5 h-3.5 text-[#A78BFA]" />
                    <span>Use Manual ID Card</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setLivePhotoData(null)}
                    className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF] flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span>Retake Photograph</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep('verify')}
                    className="h-9 px-4 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold hover:bg-[#4A7CE0]"
                  >
                    Proceed to Side-by-Side Comparison
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* STEP 3: SIDE-BY-SIDE PHOTO VERIFICATION */}
        {step === 'verify' && verifiedData && (
          <div className="mt-4 space-y-4">
            <div className="p-3.5 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div>
                <div className="text-[#64748B]">Student</div>
                <div className="font-semibold text-[#263247]">{verifiedData.student.fullName}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Roll / Class</div>
                <div className="font-mono text-[#263247]">
                  {verifiedData.student.rollNumber} · {verifiedData.student.className}{' '}
                  {verifiedData.student.divisionName}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Date</div>
                <div className="font-mono text-[#263247]">{attendanceDate}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Current Time</div>
                <div className="font-mono text-[#5B8DEF]">{nowClock}</div>
              </div>
            </div>

            {!verifiedData.hasRegisteredPhoto && (
              <div className="p-3 rounded-xl bg-[#F4CE62]/15 border border-[#F4CE62]/40 flex items-center justify-between gap-3">
                <div className="text-xs text-[#263247]">
                  No registered student photograph exists. Please inspect the student&apos;s school ID
                  card using Manual ID Verification.
                </div>
                <button
                  type="button"
                  disabled={!canConfirmVerify}
                  onClick={() => setStep('manual_id')}
                  className="shrink-0 h-8 px-3 rounded-xl bg-[#FFB86B] text-[#263247] text-xs font-semibold disabled:opacity-45"
                >
                  Inspect ID Card
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="border border-[#E5ECF8] rounded-2xl p-3 bg-[#F8FAFF]/40">
                <div className="text-xs font-semibold text-[#5B8DEF] mb-2">
                  Registered Student Photo
                </div>
                <div className="aspect-square rounded-xl bg-white border border-[#E5ECF8] overflow-hidden flex items-center justify-center">
                  {verifiedData.registeredPhotoData ? (
                    <img
                      src={verifiedData.registeredPhotoData}
                      alt="Registered student"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="text-xs text-[#94A3B8] p-4 text-center">
                      No registered photograph on file
                    </div>
                  )}
                </div>
              </div>

              <div className="border border-[#E5ECF8] rounded-2xl p-3 bg-[#F8FAFF]/40">
                <div className="text-xs font-semibold text-[#379E85] mb-2">
                  Newly Captured Live Photo
                </div>
                <div className="aspect-square rounded-xl bg-white border border-[#E5ECF8] overflow-hidden flex items-center justify-center">
                  {livePhotoData && (
                    <img
                      src={livePhotoData}
                      alt="Newly captured live"
                      className="w-full h-full object-cover"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="text-[11px] text-[#64748B]">
              Visual comparison is performed manually by an authorized teacher or administrator. No
              automated facial recognition or biometric scoring is performed.
            </div>

            {rejectionMode && (
              <div className="p-3 rounded-xl border border-red-200 bg-red-50 space-y-2">
                <label className="block text-xs font-medium text-red-900">
                  Rejection Reason (optional)
                </label>
                <input
                  type="text"
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="e.g., Photo does not match person presenting pass"
                  className="w-full h-9 px-3 text-xs border border-red-200 rounded-xl bg-white focus:outline-none focus:border-red-600"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy || !canConfirmVerify}
                    onClick={() => handleConfirmOrReject('rejected')}
                    className="h-8 px-3 rounded-xl bg-[#EF6B6B] text-white text-xs font-semibold hover:bg-[#DC5555] disabled:opacity-50"
                  >
                    Save Rejection (Do Not Mark Present)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejectionMode(false)}
                    className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white text-xs text-[#263247]"
                  >
                    Back
                  </button>
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-[#EDF2FC] flex flex-wrap gap-2">
              {verifiedData.hasRegisteredPhoto && (
                <button
                  type="button"
                  disabled={busy || !canConfirmVerify}
                  onClick={() => handleConfirmOrReject('confirmed')}
                  className="h-9 px-4 rounded-xl bg-[#55BFA5] text-white text-xs font-semibold hover:bg-[#44AD93] flex items-center gap-1.5 disabled:opacity-45 shadow-xs"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Confirm Identity &amp; Mark Present</span>
                </button>
              )}

              <button
                type="button"
                disabled={busy || !canConfirmVerify}
                onClick={() => setRejectionMode(true)}
                className="h-9 px-3 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-xs font-medium flex items-center gap-1.5 disabled:opacity-45"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Reject / Not Verified</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setLivePhotoData(null);
                  setStep('capture');
                }}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-[#263247] hover:bg-[#F8FAFF] text-xs font-medium"
              >
                Retake Photograph
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setVerifiedData(null);
                  setLivePhotoData(null);
                  setStep('scan');
                }}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-[#263247] hover:bg-[#F8FAFF] text-xs font-medium"
              >
                Cancel &amp; Scan Another Pass
              </button>
            </div>
          </div>
        )}

        {/* MANUAL ID CARD VERIFICATION */}
        {step === 'manual_id' && verifiedData && (
          <form onSubmit={handleManualIdSubmit} className="mt-4 space-y-4">
            <div className="p-3.5 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-[#64748B]">Student Name</div>
                <div className="font-semibold text-[#263247]">{verifiedData.student.fullName}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Roll Number</div>
                <div className="font-mono text-[#263247]">{verifiedData.student.rollNumber}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Student ID</div>
                <div className="font-mono text-[#263247]">{verifiedData.student.studentCode}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Division</div>
                <div className="text-[#263247]">{verifiedData.student.divisionName}</div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Inspected Identity Document
              </label>
              <select
                value={idDocType}
                onChange={(e) => setIdDocType(e.target.value)}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              >
                <option value="School ID Card">School ID Card</option>
                <option value="Exam Admit Card">Exam Admit Card</option>
                <option value="Government Photo ID">Government Photo ID</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Verification Reason / Observation
              </label>
              <input
                type="text"
                required
                value={manualReason}
                onChange={(e) => setManualReason(e.target.value)}
                placeholder="e.g., Inspected physical school ID card; camera unavailable"
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div className="pt-2 border-t border-[#EDF2FC] flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !canConfirmVerify}
                className="h-9 px-4 rounded-xl bg-[#55BFA5] text-white text-xs font-semibold hover:bg-[#44AD93] disabled:opacity-45"
              >
                {busy ? 'Confirming...' : 'Confirm Manual ID & Mark Present'}
              </button>
            </div>
          </form>
        )}

        {/* QR EXIT / CHECK-OUT CONFIRMATION */}
        {step === 'checkout' && verifiedData && (
          <div className="mt-4 space-y-4">
            <div className="p-4 rounded-2xl bg-[#F8FAFF] border border-[#E5ECF8] flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="w-16 h-16 rounded-2xl border border-[#DCE5F5] bg-white overflow-hidden flex items-center justify-center shrink-0">
                {verifiedData.registeredPhotoData ? (
                  <img
                    src={verifiedData.registeredPhotoData}
                    alt={verifiedData.student.fullName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-sm font-bold text-[#4373D6]">
                    {verifiedData.student.fullName
                      .split(' ')
                      .map((p) => p[0])
                      .join('')
                      .slice(0, 2)
                      .toUpperCase()}
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <div className="text-[#64748B]">Student</div>
                  <div className="font-semibold text-[#263247] text-sm">
                    {verifiedData.student.fullName}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Roll / Class</div>
                  <div className="font-mono text-[#263247]">
                    Roll {verifiedData.student.rollNumber} · {verifiedData.student.className}{' '}
                    {verifiedData.student.divisionName}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Checked In At</div>
                  <div className="font-mono text-[#379E85] font-medium">
                    {verifiedData.checkInTime
                      ? new Date(verifiedData.checkInTime).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Checked In'}
                  </div>
                </div>
                <div>
                  <div className="text-[#64748B]">Exit Time ({attendanceDate})</div>
                  <div className="font-mono text-[#6D4CD9] font-semibold">{nowClock}</div>
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#A78BFA]/10 border border-[#A78BFA]/35 text-xs text-[#263247]">
              Confirming exit will record check-out for{' '}
              <span className="font-semibold">{verifiedData.student.fullName}</span> and immediately
              notify their registered parent/guardian that the student is out from class.
            </div>

            <div className="pt-2 border-t border-[#EDF2FC] flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setVerifiedData(null);
                  setStep('scan');
                }}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF]"
              >
                Scan Another Pass
              </button>
              <button
                type="button"
                disabled={busy || !canScanQr}
                onClick={handleConfirmQrCheckOut}
                className="h-9 px-4 rounded-xl bg-[#6D4CD9] text-white text-xs font-semibold hover:bg-[#5B3BC4] inline-flex items-center gap-1.5 disabled:opacity-45 shadow-xs"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{busy ? 'Recording Exit...' : 'Confirm Exit & Notify Parent'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
