import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Keyboard,
  Loader2,
  LogOut,
  Pause,
  Play,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  SwitchCamera,
  Upload,
  XCircle,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api.ts';
import type { AuthUser, OrganizationInfo, SmsDispatchOutcome } from '../types.ts';

interface ContinueScanningViewProps {
  user: AuthUser;
  organization: OrganizationInfo | null;
  onAttendanceRecorded: () => void;
}

type CameraFacing = 'environment' | 'user';
type CameraState = 'starting' | 'active' | 'error';
type ScanPhase =
  | 'scanning'
  | 'verifying'
  | 'countdown'
  | 'capturing'
  | 'saving'
  | 'result'
  | 'consent_blocked'
  | 'capture_error'
  | 'paused';

interface VerifiedStudentInfo {
  id: number;
  studentCode: string;
  fullName: string;
  rollNumber: string;
  classId: number;
  className: string;
  divisionId: number;
  divisionName: string;
  photoConsent?: boolean;
}

interface QrVerifyResponse {
  scanAction: 'check_in' | 'check_out';
  qrPassId: number;
  qrToken: string;
  attendanceDate: string;
  checkInTime?: string | null;
  student: VerifiedStudentInfo;
}

interface VerifyPhotoResponse {
  status: 'present' | 'not_checked_in';
  photoRecordId?: number;
  smsOutcome?: SmsDispatchOutcome | null;
}

interface CheckoutResponse {
  status: 'checked_out';
  smsOutcome?: SmsDispatchOutcome | null;
}

interface ScanOutcome {
  id: string;
  eventType: 'check_in' | 'check_out' | 'duplicate' | 'consent_blocked' | 'error';
  studentName: string;
  classLabel: string;
  rollNumber: string;
  statusLabel: string;
  message: string;
  smsSummary: string | null;
  timestamp: string;
  capturedPreview?: string | null;
}

interface SavedCameraPref {
  facing: CameraFacing;
  deviceId?: string;
}

const CAMERA_PREF_KEY = 'dp_continue_scan_camera_v1';
const SCAN_INTERVAL_MS = 180;
const COUNTDOWN_SECONDS = 3;
const SUCCESS_COOLDOWN_MS = 10_000;
const ISSUE_COOLDOWN_MS = 4_000;
const RESULT_HOLD_MS = 2_000;
const TOAST_HOLD_MS = 3_400;
const MAX_HISTORY_ITEMS = 30;

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatReadableDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function loadCameraPref(): SavedCameraPref {
  try {
    const raw = window.localStorage.getItem(CAMERA_PREF_KEY);
    if (!raw) return { facing: 'environment' };
    const parsed = JSON.parse(raw) as Partial<SavedCameraPref>;
    const facing: CameraFacing = parsed.facing === 'user' ? 'user' : 'environment';
    const deviceId =
      typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length > 0
        ? parsed.deviceId.trim()
        : undefined;
    return { facing, deviceId };
  } catch {
    return { facing: 'environment' };
  }
}

function saveCameraPref(pref: SavedCameraPref): void {
  try {
    window.localStorage.setItem(CAMERA_PREF_KEY, JSON.stringify(pref));
  } catch {
    // Ignore storage unavailability in private browsing or restricted WebViews
  }
}

function matchesFacingLabel(label: string, facing: CameraFacing): boolean {
  const lower = label.toLowerCase();
  if (facing === 'environment') {
    return /\b(back|rear|environment|world|external|main)\b/.test(lower);
  }
  return /\b(front|user|face|facetime|selfie|integrated|built-in)\b/.test(lower);
}

function describeCameraError(err: unknown): string {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Camera access requires a secure (HTTPS) connection. Use the QR upload or manual pass entry below.';
  }
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Allow camera access in your browser settings, then tap Retry Camera.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was detected on this device. You can still upload a QR image or enter the pass token below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is currently busy in another app or tab. Close the other camera app and tap Retry Camera.';
  }
  if (name === 'OverconstrainedError') {
    return 'The selected camera is not available on this device. Try switching to the other camera.';
  }
  if (name === 'SecurityError') {
    return 'Camera access was blocked by browser security policy.';
  }
  return err instanceof Error && err.message
    ? err.message
    : 'Unable to start the camera. Please retry or use manual QR entry below.';
}

function summarizeSms(outcome: SmsDispatchOutcome | null | undefined): string | null {
  if (!outcome) return null;
  if (outcome.disabled) return 'Parent SMS disabled';
  if (outcome.duplicatePrevented) return 'SMS already sent today';
  if (outcome.unverifiedSampleContact) return 'SMS skipped (sample contact)';
  if (!outcome.triggered) return null;
  if (outcome.status === 'sent' || outcome.status === 'delivered') {
    return outcome.recipientPhone ? `SMS sent to ${outcome.recipientPhone}` : 'Parent SMS sent';
  }
  if (outcome.status === 'pending' || outcome.status === 'sending') {
    return outcome.recipientPhone ? `SMS queued for ${outcome.recipientPhone}` : 'Parent SMS queued';
  }
  if (outcome.status === 'failed') {
    return 'SMS delivery failed';
  }
  return null;
}

function getApiErrorPayload(err: ApiError): Record<string, unknown> {
  return err.data && typeof err.data === 'object' ? (err.data as Record<string, unknown>) : {};
}

export const ContinueScanningView: React.FC<ContinueScanningViewProps> = ({
  user,
  organization,
  onAttendanceRecorded,
}) => {
  const canScanQr = user.teacherPermissions ? user.teacherPermissions.canScanQr !== false : true;
  const canConfirmPhoto = user.teacherPermissions
    ? user.teacherPermissions.canManualVerify !== false
    : true;
  const requirePhotoConsent = organization?.settings?.requirePhotoConsent !== false;
  const photoRetentionDays = organization?.settings?.photoRetentionDays ?? 365;
  const attendanceDate = getTodayIso();

  const initialPrefRef = useRef<SavedCameraPref>(loadCameraPref());
  const [selectedFacing, setSelectedFacing] = useState<CameraFacing>(initialPrefRef.current.facing);
  const [activeFacing, setActiveFacing] = useState<CameraFacing>(initialPrefRef.current.facing);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    initialPrefRef.current.deviceId || ''
  );
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraNote, setCameraNote] = useState<string | null>(null);
  const [cameraState, setCameraState] = useState<CameraState>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);

  const [phase, setPhase] = useState<ScanPhase>('scanning');
  const [countdown, setCountdown] = useState<number>(COUNTDOWN_SECONDS);
  const [activeVerification, setActiveVerification] = useState<QrVerifyResponse | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [cooldownHint, setCooldownHint] = useState<string | null>(null);
  const [floatingBanner, setFloatingBanner] = useState<ScanOutcome | null>(null);
  const [lastOutcome, setLastOutcome] = useState<ScanOutcome | null>(null);
  const [sessionLog, setSessionLog] = useState<ScanOutcome[]>([]);
  const [stats, setStats] = useState({ checkedIn: 0, checkedOut: 0, issues: 0 });

  const [showManualEntry, setShowManualEntry] = useState(false);
  const [manualToken, setManualToken] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodeAtRef = useRef<number>(0);
  const countdownTimerRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const cooldownHintTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const sessionEpochRef = useRef<number>(0);
  const cameraRequestIdRef = useRef<number>(0);
  const processingRef = useRef<boolean>(false);
  const phaseRef = useRef<ScanPhase>('scanning');
  const cameraStateRef = useRef<CameraState>('starting');
  const recentTokenCooldownRef = useRef<Map<string, number>>(new Map());
  const onAttendanceRecordedRef = useRef(onAttendanceRecorded);
  const handleTokenScannedRef = useRef<(token: string) => void>(() => {});

  useEffect(() => {
    onAttendanceRecordedRef.current = onAttendanceRecorded;
  }, [onAttendanceRecorded]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    cameraStateRef.current = cameraState;
  }, [cameraState]);

  const clearFlowTimers = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors on already-ended tracks
        }
      });
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // Ignore pause errors
      }
      video.srcObject = null;
    }
  }, []);

  const stopScanLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const showFloating = useCallback((outcome: ScanOutcome) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setFloatingBanner(outcome);
    toastTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setFloatingBanner(null);
      }
      toastTimerRef.current = null;
    }, TOAST_HOLD_MS);
  }, []);

  const showCooldownNotice = useCallback((text: string) => {
    if (cooldownHintTimerRef.current !== null) {
      window.clearTimeout(cooldownHintTimerRef.current);
    }
    setCooldownHint(text);
    cooldownHintTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setCooldownHint(null);
      }
      cooldownHintTimerRef.current = null;
    }, 1_600);
  }, []);

  const recordOutcome = useCallback(
    (outcome: ScanOutcome, options?: { floating?: boolean }) => {
      setLastOutcome(outcome);
      const logEntry: ScanOutcome = { ...outcome, capturedPreview: null };
      setSessionLog((prev) => [logEntry, ...prev].slice(0, MAX_HISTORY_ITEMS));
      setStats((prev) => ({
        checkedIn: prev.checkedIn + (outcome.eventType === 'check_in' ? 1 : 0),
        checkedOut: prev.checkedOut + (outcome.eventType === 'check_out' ? 1 : 0),
        issues:
          prev.issues +
          (outcome.eventType !== 'check_in' && outcome.eventType !== 'check_out' ? 1 : 0),
      }));
      if (options?.floating) {
        showFloating(outcome);
      }
    },
    [showFloating]
  );

  const returnToScanning = useCallback(() => {
    sessionEpochRef.current += 1;
    clearFlowTimers();
    processingRef.current = false;
    setActiveVerification(null);
    setStatusMessage(null);
    setCountdown(COUNTDOWN_SECONDS);
    phaseRef.current = 'scanning';
    setPhase('scanning');
  }, [clearFlowTimers]);

  const startCamera = useCallback(
    async (targetFacing: CameraFacing, explicitDeviceId?: string) => {
      const requestId = ++cameraRequestIdRef.current;
      setCameraState('starting');
      setCameraError(null);
      setCameraNote(null);

      // Stop existing tracks first because Android camera HAL rejects opening front and back simultaneously
      stopCameraStream();

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        if (!mountedRef.current || requestId !== cameraRequestIdRef.current) return;
        setCameraState('error');
        setCameraError(describeCameraError(new Error('Camera API unavailable in this browser.')));
        return;
      }

      let knownDevices: MediaDeviceInfo[] = [];
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        knownDevices = all.filter((d) => d.kind === 'videoinput');
      } catch {
        knownDevices = [];
      }

      const candidateConstraints: MediaStreamConstraints[] = [];

      if (explicitDeviceId) {
        candidateConstraints.push({
          audio: false,
          video: {
            deviceId: { exact: explicitDeviceId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
      } else {
        const labelMatched = knownDevices.find((d) => matchesFacingLabel(d.label, targetFacing));
        if (labelMatched && labelMatched.deviceId) {
          candidateConstraints.push({
            audio: false,
            video: {
              deviceId: { exact: labelMatched.deviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          });
        }
      }

      // Exact facingMode helps Android Chrome honor front/back switching; ideal + bare video cover desktop webcams
      candidateConstraints.push({
        audio: false,
        video: {
          facingMode: { exact: targetFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      candidateConstraints.push({
        audio: false,
        video: {
          facingMode: { ideal: targetFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      candidateConstraints.push({ audio: false, video: true });

      let acquiredStream: MediaStream | null = null;
      let lastErr: unknown = null;

      for (const constraints of candidateConstraints) {
        try {
          acquiredStream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastErr = err;
          const errName = err instanceof Error ? err.name : '';
          if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError') {
            break;
          }
        }
      }

      if (!mountedRef.current || requestId !== cameraRequestIdRef.current) {
        acquiredStream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (!acquiredStream) {
        setCameraState('error');
        setCameraError(describeCameraError(lastErr));
        return;
      }

      streamRef.current = acquiredStream;
      const track = acquiredStream.getVideoTracks()[0];
      const settings = track?.getSettings ? track.getSettings() : {};
      const resolvedDeviceId = typeof settings.deviceId === 'string' ? settings.deviceId : '';
      const resolvedFacing: CameraFacing =
        settings.facingMode === 'user'
          ? 'user'
          : settings.facingMode === 'environment'
            ? 'environment'
            : track?.label && matchesFacingLabel(track.label, 'user')
              ? 'user'
              : track?.label && matchesFacingLabel(track.label, 'environment')
                ? 'environment'
                : targetFacing;

      const video = videoRef.current;
      if (video) {
        video.srcObject = acquiredStream;
        try {
          await video.play();
        } catch {
          // Autoplay may still render once metadata loads with muted+playsInline
        }
      }

      let refreshedDevices: MediaDeviceInfo[] = knownDevices;
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        refreshedDevices = all.filter((d) => d.kind === 'videoinput');
      } catch {
        // Keep previous device list
      }

      if (!mountedRef.current || requestId !== cameraRequestIdRef.current) {
        stopCameraStream();
        return;
      }

      setCameras(refreshedDevices);
      setActiveFacing(resolvedFacing);
      setSelectedDeviceId(resolvedDeviceId);
      setCameraState('active');
      saveCameraPref({
        facing: targetFacing,
        deviceId: explicitDeviceId || (resolvedFacing === targetFacing ? resolvedDeviceId || undefined : undefined),
      });

      if (refreshedDevices.length === 1 && resolvedFacing !== targetFacing) {
        setCameraNote('Only one camera is available on this device; using the default camera.');
      } else if (refreshedDevices.length === 1 && targetFacing === 'environment') {
        setCameraNote(null);
      }
    },
    [stopCameraStream]
  );

  const captureFrameAsJpeg = useCallback((): string | null => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }
    const maxWidth = 640;
    const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
    const width = Math.max(160, Math.round(video.videoWidth * scale));
    const height = Math.max(120, Math.round(video.videoHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    try {
      ctx.drawImage(video, 0, 0, width, height);
      const dataUri = canvas.toDataURL('image/jpeg', 0.85);
      if (!dataUri.startsWith('data:image/jpeg;base64,') || dataUri.length < 200) {
        return null;
      }
      return dataUri;
    } catch {
      return null;
    }
  }, []);

  const captureAndSaveCheckIn = useCallback(
    async (verified: QrVerifyResponse, epoch: number) => {
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;

      phaseRef.current = 'capturing';
      setPhase('capturing');

      const livePhotoData = captureFrameAsJpeg();
      if (!livePhotoData) {
        const stu = verified.student;
        const msg = 'Could not capture a live photo from the camera. Attendance was not marked Present.';
        setStatusMessage(msg);
        recordOutcome({
          id: `${Date.now()}-${Math.random()}`,
          eventType: 'error',
          studentName: stu.fullName,
          classLabel: `${stu.className} - ${stu.divisionName}`,
          rollNumber: stu.rollNumber,
          statusLabel: 'Photo Capture Failed',
          message: msg,
          smsSummary: null,
          timestamp: formatClockTime(new Date()),
        });
        phaseRef.current = 'capture_error';
        setPhase('capture_error');
        return;
      }

      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      phaseRef.current = 'saving';
      setPhase('saving');

      try {
        const saved = await apiRequest<VerifyPhotoResponse>('/api/attendance/verify-photo', {
          method: 'POST',
          body: JSON.stringify({
            studentId: verified.student.id,
            qrPassId: verified.qrPassId,
            attendanceDate: verified.attendanceDate,
            livePhotoData,
            result: 'confirmed',
            continuousMode: true,
          }),
        });

        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;

        recentTokenCooldownRef.current.set(verified.qrToken, Date.now() + SUCCESS_COOLDOWN_MS);
        const stu = verified.student;
        const outcome: ScanOutcome = {
          id: `${Date.now()}-${Math.random()}`,
          eventType: 'check_in',
          studentName: stu.fullName,
          classLabel: `${stu.className} - ${stu.divisionName}`,
          rollNumber: stu.rollNumber,
          statusLabel: 'Present · Checked In',
          message: 'Photo captured and saved securely. Student marked Present.',
          smsSummary: summarizeSms(saved.smsOutcome),
          timestamp: formatClockTime(new Date()),
          capturedPreview: livePhotoData,
        };
        recordOutcome(outcome);
        onAttendanceRecordedRef.current();

        phaseRef.current = 'result';
        setPhase('result');
        resumeTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current && epoch === sessionEpochRef.current) {
            returnToScanning();
          }
        }, RESULT_HOLD_MS);
      } catch (err) {
        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
        const stu = verified.student;

        if (err instanceof ApiError) {
          const payload = getApiErrorPayload(err);
          if (err.status === 403 && payload.missingPhotoConsent) {
            recentTokenCooldownRef.current.set(verified.qrToken, Date.now() + ISSUE_COOLDOWN_MS);
            const msg = err.message || 'Photo consent is required before saving an attendance photo.';
            setStatusMessage(msg);
            recordOutcome({
              id: `${Date.now()}-${Math.random()}`,
              eventType: 'consent_blocked',
              studentName: stu.fullName,
              classLabel: `${stu.className} - ${stu.divisionName}`,
              rollNumber: stu.rollNumber,
              statusLabel: 'Consent Required',
              message: msg,
              smsSummary: null,
              timestamp: formatClockTime(new Date()),
            });
            phaseRef.current = 'consent_blocked';
            setPhase('consent_blocked');
            return;
          }

          if (err.status === 409 && payload.alreadyCheckedIn) {
            recentTokenCooldownRef.current.set(verified.qrToken, Date.now() + ISSUE_COOLDOWN_MS);
            const alreadyOut = Boolean(payload.alreadyCheckedOut);
            recordOutcome(
              {
                id: `${Date.now()}-${Math.random()}`,
                eventType: 'duplicate',
                studentName: stu.fullName,
                classLabel: `${stu.className} - ${stu.divisionName}`,
                rollNumber: stu.rollNumber,
                statusLabel: alreadyOut ? 'Already Checked Out' : 'Already Checked In',
                message: err.message,
                smsSummary: null,
                timestamp: formatClockTime(new Date()),
              },
              { floating: true }
            );
            returnToScanning();
            return;
          }
        }

        const msg = `${err instanceof Error ? err.message : 'Failed to save attendance photo.'} Attendance was not marked Present.`;
        setStatusMessage(msg);
        recordOutcome({
          id: `${Date.now()}-${Math.random()}`,
          eventType: 'error',
          studentName: stu.fullName,
          classLabel: `${stu.className} - ${stu.divisionName}`,
          rollNumber: stu.rollNumber,
          statusLabel: 'Save Failed',
          message: msg,
          smsSummary: null,
          timestamp: formatClockTime(new Date()),
        });
        phaseRef.current = 'capture_error';
        setPhase('capture_error');
      }
    },
    [captureFrameAsJpeg, recordOutcome, returnToScanning]
  );

  const beginCheckInCountdown = useCallback(
    (verified: QrVerifyResponse) => {
      const epoch = ++sessionEpochRef.current;
      clearFlowTimers();
      setActiveVerification(verified);
      setStatusMessage(null);
      setFloatingBanner(null);

      if (cameraStateRef.current !== 'active') {
        const msg = 'Camera is not active. Start the camera before capturing the check-in photo. Attendance was not marked Present.';
        setStatusMessage(msg);
        phaseRef.current = 'capture_error';
        setPhase('capture_error');
        return;
      }

      phaseRef.current = 'countdown';
      setPhase('countdown');
      setCountdown(COUNTDOWN_SECONDS);

      const tick = (remaining: number) => {
        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
        if (remaining <= 1) {
          countdownTimerRef.current = window.setTimeout(() => {
            countdownTimerRef.current = null;
            void captureAndSaveCheckIn(verified, epoch);
          }, 1_000);
          return;
        }
        countdownTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
          setCountdown(remaining - 1);
          tick(remaining - 1);
        }, 1_000);
      };

      tick(COUNTDOWN_SECONDS);
    },
    [captureAndSaveCheckIn, clearFlowTimers]
  );

  const handleTokenScanned = useCallback(
    async (rawToken: string) => {
      const token = rawToken.trim();
      if (!token) return;
      if (!canScanQr) return;
      if (processingRef.current || phaseRef.current !== 'scanning') return;

      const now = Date.now();
      const cooldownUntil = recentTokenCooldownRef.current.get(token);
      if (cooldownUntil && cooldownUntil > now) {
        showCooldownNotice('Pass already scanned — hold the next student QR card.');
        return;
      }

      // Prune stale cooldown entries occasionally
      if (recentTokenCooldownRef.current.size > 100) {
        for (const [k, expiry] of recentTokenCooldownRef.current.entries()) {
          if (expiry <= now) recentTokenCooldownRef.current.delete(k);
        }
      }

      processingRef.current = true;
      const epoch = ++sessionEpochRef.current;
      phaseRef.current = 'verifying';
      setPhase('verifying');
      setStatusMessage(null);

      try {
        const verified = await apiRequest<QrVerifyResponse>('/api/attendance/qr/verify', {
          method: 'POST',
          body: JSON.stringify({ token, attendanceDate }),
        });

        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;

        const stu = verified.student;

        if (verified.scanAction === 'check_out') {
          // Check-out workflow: NO countdown, NO photo capture — record check-out and immediately return to scanning
          try {
            const checkoutRes = await apiRequest<CheckoutResponse>('/api/attendance/checkout', {
              method: 'POST',
              body: JSON.stringify({
                studentId: stu.id,
                qrToken: verified.qrToken,
                attendanceDate: verified.attendanceDate,
                method: 'qr_pass',
              }),
            });

            if (!mountedRef.current || epoch !== sessionEpochRef.current) return;

            recentTokenCooldownRef.current.set(token, Date.now() + SUCCESS_COOLDOWN_MS);
            recordOutcome(
              {
                id: `${Date.now()}-${Math.random()}`,
                eventType: 'check_out',
                studentName: stu.fullName,
                classLabel: `${stu.className} - ${stu.divisionName}`,
                rollNumber: stu.rollNumber,
                statusLabel: 'Checked Out',
                message: 'Exit recorded automatically. No photo required.',
                smsSummary: summarizeSms(checkoutRes.smsOutcome),
                timestamp: formatClockTime(new Date()),
              },
              { floating: true }
            );
            onAttendanceRecordedRef.current();
          } catch (checkoutErr) {
            if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
            recentTokenCooldownRef.current.set(token, Date.now() + ISSUE_COOLDOWN_MS);
            const isDup = checkoutErr instanceof ApiError && checkoutErr.status === 409;
            recordOutcome(
              {
                id: `${Date.now()}-${Math.random()}`,
                eventType: isDup ? 'duplicate' : 'error',
                studentName: stu.fullName,
                classLabel: `${stu.className} - ${stu.divisionName}`,
                rollNumber: stu.rollNumber,
                statusLabel: isDup ? 'Already Checked Out' : 'Check-Out Failed',
                message:
                  checkoutErr instanceof Error ? checkoutErr.message : 'Unable to record check-out.',
                smsSummary: null,
                timestamp: formatClockTime(new Date()),
              },
              { floating: true }
            );
          }

          returnToScanning();
          return;
        }

        // Check-in workflow
        if (!canConfirmPhoto) {
          recentTokenCooldownRef.current.set(token, Date.now() + ISSUE_COOLDOWN_MS);
          recordOutcome(
            {
              id: `${Date.now()}-${Math.random()}`,
              eventType: 'error',
              studentName: stu.fullName,
              classLabel: `${stu.className} - ${stu.divisionName}`,
              rollNumber: stu.rollNumber,
              statusLabel: 'Permission Required',
              message:
                'Photo verification permission is disabled for your account. Attendance was not marked Present.',
              smsSummary: null,
              timestamp: formatClockTime(new Date()),
            },
            { floating: true }
          );
          returnToScanning();
          return;
        }

        if (requirePhotoConsent && !stu.photoConsent) {
          recentTokenCooldownRef.current.set(token, Date.now() + ISSUE_COOLDOWN_MS);
          const msg =
            'Photo consent is not recorded for this student. Attendance was not marked Present. Ask an administrator to record consent in the student profile first.';
          setActiveVerification(verified);
          setStatusMessage(msg);
          recordOutcome({
            id: `${Date.now()}-${Math.random()}`,
            eventType: 'consent_blocked',
            studentName: stu.fullName,
            classLabel: `${stu.className} - ${stu.divisionName}`,
            rollNumber: stu.rollNumber,
            statusLabel: 'Consent Required',
            message: msg,
            smsSummary: null,
            timestamp: formatClockTime(new Date()),
          });
          phaseRef.current = 'consent_blocked';
          setPhase('consent_blocked');
          return;
        }

        beginCheckInCountdown(verified);
      } catch (err) {
        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
        recentTokenCooldownRef.current.set(token, Date.now() + ISSUE_COOLDOWN_MS);

        let studentName = 'Unrecognized QR Pass';
        let classLabel = 'Not registered';
        let rollNumber = '—';
        let eventType: ScanOutcome['eventType'] = 'error';
        let statusLabel = 'Invalid QR Code';
        let message = 'Invalid or unregistered QR code. Attendance was not marked.';

        if (err instanceof ApiError) {
          const payload = getApiErrorPayload(err);
          const payloadStudent =
            payload.student && typeof payload.student === 'object'
              ? (payload.student as Partial<VerifiedStudentInfo>)
              : null;
          if (payloadStudent?.fullName) {
            studentName = payloadStudent.fullName;
            classLabel =
              payloadStudent.className && payloadStudent.divisionName
                ? `${payloadStudent.className} - ${payloadStudent.divisionName}`
                : '—';
            rollNumber = payloadStudent.rollNumber || '—';
          }
          message = err.message || message;
          if (err.status === 409) {
            eventType = 'duplicate';
            statusLabel = payload.alreadyCheckedOut ? 'Already Checked Out' : 'Already Checked In';
          } else if (err.status === 403) {
            statusLabel = 'Access Denied';
            if (!payloadStudent?.fullName) studentName = 'Outside Assigned Class';
          } else if (err.status === 400) {
            statusLabel = 'Inactive / Revoked';
            if (!payloadStudent?.fullName) studentName = 'Pass Not Active';
          }
        } else if (err instanceof Error && err.message) {
          message = err.message;
        }

        recordOutcome(
          {
            id: `${Date.now()}-${Math.random()}`,
            eventType,
            studentName,
            classLabel,
            rollNumber,
            statusLabel,
            message,
            smsSummary: null,
            timestamp: formatClockTime(new Date()),
          },
          { floating: true }
        );
        returnToScanning();
      }
    },
    [
      attendanceDate,
      beginCheckInCountdown,
      canConfirmPhoto,
      canScanQr,
      recordOutcome,
      requirePhotoConsent,
      returnToScanning,
      showCooldownNotice,
    ]
  );

  useEffect(() => {
    handleTokenScannedRef.current = (token: string) => {
      void handleTokenScanned(token);
    };
  }, [handleTokenScanned]);

  // Continuous QR decode loop via requestAnimationFrame (throttled for mobile battery)
  useEffect(() => {
    if (!canScanQr) return;

    const tick = (timestamp: number) => {
      if (!mountedRef.current) return;
      rafRef.current = window.requestAnimationFrame(tick);

      if (phaseRef.current !== 'scanning' || cameraStateRef.current !== 'active' || processingRef.current) {
        return;
      }
      if (timestamp - lastDecodeAtRef.current < SCAN_INTERVAL_MS) {
        return;
      }
      lastDecodeAtRef.current = timestamp;

      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }

      if (!scanCanvasRef.current) {
        scanCanvasRef.current = document.createElement('canvas');
      }
      const canvas = scanCanvasRef.current;
      const targetWidth = Math.min(video.videoWidth, 640);
      const scale = targetWidth / video.videoWidth;
      const targetHeight = Math.round(video.videoHeight * scale);
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      try {
        ctx.drawImage(video, 0, 0, targetWidth, targetHeight);
        const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (decoded && decoded.data && decoded.data.trim()) {
          handleTokenScannedRef.current(decoded.data.trim());
        }
      } catch {
        // Ignore transient frame read errors during stream renegotiation
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      stopScanLoop();
    };
  }, [canScanQr, stopScanLoop]);

  // Mount camera once & release cleanly on unmount or pagehide
  useEffect(() => {
    mountedRef.current = true;
    if (canScanQr) {
      void startCamera(initialPrefRef.current.facing, initialPrefRef.current.deviceId);
    }

    const handlePageHide = () => {
      sessionEpochRef.current += 1;
      clearFlowTimers();
      stopScanLoop();
      stopCameraStream();
    };
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', handlePageHide);
      sessionEpochRef.current += 1;
      clearFlowTimers();
      stopScanLoop();
      stopCameraStream();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (cooldownHintTimerRef.current !== null) window.clearTimeout(cooldownHintTimerRef.current);
    };
  }, [canScanQr, clearFlowTimers, startCamera, stopCameraStream, stopScanLoop]);

  const handleSelectFacing = (facing: CameraFacing) => {
    setSelectedFacing(facing);
    setSelectedDeviceId('');
    saveCameraPref({ facing });
    void startCamera(facing);
  };

  const handleSelectDevice = (deviceId: string) => {
    const device = cameras.find((c) => c.deviceId === deviceId);
    const inferredFacing: CameraFacing = device?.label
      ? matchesFacingLabel(device.label, 'user')
        ? 'user'
        : matchesFacingLabel(device.label, 'environment')
          ? 'environment'
          : selectedFacing
      : selectedFacing;
    setSelectedFacing(inferredFacing);
    setSelectedDeviceId(deviceId);
    saveCameraPref({ facing: inferredFacing, deviceId });
    void startCamera(inferredFacing, deviceId);
  };

  const handleTogglePause = () => {
    if (phase === 'paused') {
      returnToScanning();
    } else {
      sessionEpochRef.current += 1;
      clearFlowTimers();
      processingRef.current = false;
      setActiveVerification(null);
      setStatusMessage(null);
      setCountdown(COUNTDOWN_SECONDS);
      phaseRef.current = 'paused';
      setPhase('paused');
    }
  };

  const handleCancelCountdown = () => {
    if (activeVerification) {
      recentTokenCooldownRef.current.set(
        activeVerification.qrToken,
        Date.now() + ISSUE_COOLDOWN_MS
      );
    }
    returnToScanning();
  };

  const handleRetryCapture = () => {
    if (activeVerification) {
      beginCheckInCountdown(activeVerification);
    } else {
      returnToScanning();
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualToken.trim();
    if (!trimmed) return;
    if (phase === 'paused') {
      returnToScanning();
    }
    setManualToken('');
    void handleTokenScanned(trimmed);
  };

  const handleQrImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showCooldownNotice('Please choose an image file containing a QR code.');
      return;
    }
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
        const imageData = ctx.getImageData(0, 0, img.width, img.height);
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (decoded?.data?.trim()) {
          if (phaseRef.current === 'paused') returnToScanning();
          void handleTokenScanned(decoded.data.trim());
        } else {
          recordOutcome(
            {
              id: `${Date.now()}-${Math.random()}`,
              eventType: 'error',
              studentName: 'QR Image Unreadable',
              classLabel: '—',
              rollNumber: '—',
              statusLabel: 'No QR Found',
              message: 'Could not detect a QR code in the uploaded image.',
              smsSummary: null,
              timestamp: formatClockTime(new Date()),
            },
            { floating: true }
          );
        }
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      }
    };
    reader.readAsDataURL(file);
  };

  const phaseLabel = (() => {
    if (cameraState === 'starting') return 'Starting camera...';
    if (cameraState === 'error') return 'Camera unavailable';
    switch (phase) {
      case 'scanning':
        return 'Ready · Scanning QR';
      case 'verifying':
        return 'Verifying QR pass...';
      case 'countdown':
        return 'Check-In · Photo countdown';
      case 'capturing':
        return 'Capturing photo...';
      case 'saving':
        return 'Saving attendance...';
      case 'result':
        return 'Check-In confirmed';
      case 'consent_blocked':
        return 'Photo consent required';
      case 'capture_error':
        return 'Photo capture issue';
      case 'paused':
        return 'Scanning paused';
    }
  })();

  const outcomeBadgeClass = (type: ScanOutcome['eventType']) => {
    switch (type) {
      case 'check_in':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'check_out':
        return 'bg-blue-50 text-blue-700 border-blue-200';
      case 'duplicate':
      case 'consent_blocked':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'error':
        return 'bg-red-50 text-red-700 border-red-200';
    }
  };

  if (!canScanQr) {
    return (
      <div className="max-w-2xl mx-auto">
        <div className="bg-white border border-[#E5ECF8] rounded-2xl p-6 shadow-xs text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="font-display text-lg font-bold text-[#263247]">
            QR Scanning Permission Disabled
          </h1>
          <p className="text-sm text-[#64748B]">
            Your teacher account does not currently have QR pass scanning enabled. Ask your school
            administrator to enable QR scanning in Teachers settings.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Header & Primary Controls */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-xl font-bold text-[#263247] tracking-tight">
              Continue Scanning
            </h1>
            <span className="font-mono text-xs px-2 py-0.5 rounded-lg bg-white border border-[#DCE5F5] text-[#526077]">
              {formatReadableDate(attendanceDate)}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#64748B] mt-0.5">
            Scan student QR ID cards continuously. Check-in captures a verification photo after a
            3-second countdown; check-out records immediately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-xl border border-[#DCE5F5] bg-white p-1 shadow-2xs"
            role="group"
            aria-label="Camera selection"
          >
            <button
              type="button"
              onClick={() => handleSelectFacing('environment')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                selectedFacing === 'environment'
                  ? 'bg-[#5B8DEF] text-white shadow-2xs'
                  : 'text-[#526077] hover:bg-[#F8FAFF] hover:text-[#263247]'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Back Camera</span>
            </button>
            <button
              type="button"
              onClick={() => handleSelectFacing('user')}
              className={`h-9 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                selectedFacing === 'user'
                  ? 'bg-[#5B8DEF] text-white shadow-2xs'
                  : 'text-[#526077] hover:bg-[#F8FAFF] hover:text-[#263247]'
              }`}
            >
              <SwitchCamera className="w-3.5 h-3.5" />
              <span>Front Camera</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleTogglePause}
            className={`h-11 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors shadow-2xs ${
              phase === 'paused'
                ? 'bg-[#55BFA5] hover:bg-[#46AD94] text-white border-[#55BFA5]'
                : 'bg-white hover:bg-red-50 text-[#263247] hover:text-[#C03E3E] border-[#DCE5F5] hover:border-red-200'
            }`}
          >
            {phase === 'paused' ? (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>Resume Scanning</span>
              </>
            ) : (
              <>
                <Pause className="w-3.5 h-3.5" />
                <span>Stop Scanning</span>
              </>
            )}
          </button>
        </div>
      </div>

      {!canConfirmPhoto && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Your account does not have photo verification confirmation enabled. Check-outs will work,
            but check-ins cannot be confirmed until an administrator enables photo verification.
          </span>
        </div>
      )}

      {/* Main Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Camera Feed Column */}
        <div className="lg:col-span-7 bg-white border border-[#E5ECF8] rounded-2xl overflow-hidden shadow-xs">
          <div className="px-4 py-2.5 border-b border-[#EDF2FC] flex flex-wrap items-center justify-between gap-2 bg-[#F8FAFF]/60">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#263247]">
              <ScanLine className="w-4 h-4 text-[#55BFA5]" />
              <span>{phaseLabel}</span>
            </div>
            {(cameras.length > 2 ||
              (cameras.length === 2 &&
                !cameras.some((c) => matchesFacingLabel(c.label, 'environment')))) && (
              <select
                aria-label="Choose camera device"
                value={selectedDeviceId}
                onChange={(e) => handleSelectDevice(e.target.value)}
                className="h-8 max-w-[200px] px-2.5 text-xs border border-[#DCE5F5] rounded-lg bg-white text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
              >
                {cameras.map((cam, idx) => (
                  <option key={cam.deviceId || idx} value={cam.deviceId}>
                    {cam.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Persistent Camera Viewport */}
          <div className="relative aspect-[4/3] sm:aspect-video bg-[#161F30] overflow-hidden">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${
                activeFacing === 'user' ? 'scale-x-[-1]' : ''
              }`}
            />

            {/* Scanning Frame Guide */}
            {cameraState === 'active' && phase === 'scanning' && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
                <div className="w-52 h-52 sm:w-60 sm:h-60 relative">
                  <span className="absolute top-0 left-0 w-7 h-7 border-t-3 border-l-3 border-white/90 rounded-tl-xl" />
                  <span className="absolute top-0 right-0 w-7 h-7 border-t-3 border-r-3 border-white/90 rounded-tr-xl" />
                  <span className="absolute bottom-0 left-0 w-7 h-7 border-b-3 border-l-3 border-white/90 rounded-bl-xl" />
                  <span className="absolute bottom-0 right-0 w-7 h-7 border-b-3 border-r-3 border-white/90 rounded-br-xl" />
                </div>
                <p className="mt-4 px-3 py-1 rounded-lg bg-[#161F30]/75 text-white text-xs font-medium backdrop-blur-[2px]">
                  {cooldownHint || 'Hold student QR ID card steady inside the frame'}
                </p>
              </div>
            )}

            {/* Floating Non-Blocking Banner for Instant Check-Out / Alerts */}
            {floatingBanner && phase === 'scanning' && (
              <div className="absolute inset-x-3 bottom-3 z-20">
                <div
                  className={`rounded-xl border px-3.5 py-2.5 shadow-md backdrop-blur-xs flex items-center justify-between gap-3 ${
                    floatingBanner.eventType === 'check_out'
                      ? 'bg-white/95 border-blue-200 text-[#263247]'
                      : floatingBanner.eventType === 'duplicate'
                        ? 'bg-white/95 border-amber-200 text-[#263247]'
                        : 'bg-white/95 border-red-200 text-[#263247]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {floatingBanner.eventType === 'check_out' ? (
                      <LogOut className="w-5 h-5 text-[#5B8DEF] shrink-0" />
                    ) : floatingBanner.eventType === 'duplicate' ? (
                      <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    ) : (
                      <XCircle className="w-5 h-5 text-[#D64B4B] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold truncate">
                        {floatingBanner.studentName} · {floatingBanner.statusLabel}
                      </div>
                      <div className="text-[11px] text-[#526077] truncate">
                        {floatingBanner.classLabel !== '—' ? `${floatingBanner.classLabel} · ` : ''}
                        {floatingBanner.message}
                        {floatingBanner.smsSummary ? ` · ${floatingBanner.smsSummary}` : ''}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFloatingBanner(null)}
                    className="text-xs font-medium text-[#64748B] hover:text-[#263247] shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Verifying Overlay */}
            {phase === 'verifying' && (
              <div className="absolute inset-0 bg-[#161F30]/55 backdrop-blur-[2px] flex flex-col items-center justify-center text-white gap-2 z-20">
                <Loader2 className="w-8 h-8 animate-spin text-[#5B8DEF]" />
                <span className="text-sm font-semibold">Validating QR pass...</span>
              </div>
            )}

            {/* 3-Second Check-In Photo Capture Countdown Overlay */}
            {phase === 'countdown' && activeVerification && (
              <div className="absolute inset-0 bg-[#161F30]/45 flex flex-col items-center justify-between p-4 sm:p-5 z-20">
                <div className="w-full max-w-md rounded-xl bg-white/95 border border-[#E5ECF8] px-4 py-2.5 text-center shadow-sm">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#55BFA5]">
                    Check-In · Face Photo Capture
                  </div>
                  <div className="font-display text-base font-bold text-[#263247] truncate">
                    {activeVerification.student.fullName}
                  </div>
                  <div className="text-xs text-[#64748B]">
                    {activeVerification.student.className} -{' '}
                    {activeVerification.student.divisionName} · Roll{' '}
                    {activeVerification.student.rollNumber}
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center">
                  <div className="w-28 h-28 sm:w-32 sm:h-32 rounded-3xl bg-[#161F30]/80 border-2 border-white/80 flex items-center justify-center shadow-lg">
                    <span className="font-display text-6xl sm:text-7xl font-bold text-white tabular-nums">
                      {countdown}
                    </span>
                  </div>
                  <p className="mt-3 px-3 py-1 rounded-lg bg-[#161F30]/80 text-white text-xs font-medium">
                    Look at the camera — capturing photo automatically
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCancelCountdown}
                  className="h-9 px-4 rounded-xl bg-white/95 hover:bg-white text-[#263247] text-xs font-semibold border border-[#DCE5F5] shadow-xs"
                >
                  Cancel Check-In
                </button>
              </div>
            )}

            {/* Capturing / Saving Overlay */}
            {(phase === 'capturing' || phase === 'saving') && (
              <div className="absolute inset-0 bg-[#161F30]/65 backdrop-blur-[2px] flex flex-col items-center justify-center text-white gap-2.5 z-20 px-4 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-[#55BFA5]" />
                <div className="text-sm font-semibold">
                  {phase === 'capturing'
                    ? 'Capturing verification photo...'
                    : 'Saving photo and marking Present...'}
                </div>
                {activeVerification && (
                  <div className="text-xs text-white/80">
                    {activeVerification.student.fullName}
                  </div>
                )}
              </div>
            )}

            {/* Check-In Success Confirmation Overlay */}
            {phase === 'result' && lastOutcome && (
              <div className="absolute inset-0 bg-[#161F30]/70 backdrop-blur-[2px] flex items-center justify-center p-4 z-20">
                <div className="w-full max-w-sm rounded-2xl bg-white border border-emerald-200 p-4 shadow-xl text-center space-y-3">
                  <div className="flex items-center justify-center gap-3">
                    {lastOutcome.capturedPreview ? (
                      <img
                        src={lastOutcome.capturedPreview}
                        alt={`Captured check-in photo for ${lastOutcome.studentName}`}
                        className="w-16 h-16 rounded-xl object-cover border border-[#DCE5F5]"
                      />
                    ) : (
                      <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                        <CheckCircle2 className="w-8 h-8" />
                      </div>
                    )}
                    <div className="text-left min-w-0">
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Present</span>
                      </span>
                      <div className="font-display text-base font-bold text-[#263247] truncate mt-1">
                        {lastOutcome.studentName}
                      </div>
                      <div className="text-xs text-[#64748B] truncate">
                        {lastOutcome.classLabel} · Roll {lastOutcome.rollNumber}
                      </div>
                    </div>
                  </div>
                  <div className="text-xs text-[#526077]">
                    Photo saved & attendance recorded at {lastOutcome.timestamp}.
                    {lastOutcome.smsSummary ? ` ${lastOutcome.smsSummary}.` : ''}
                  </div>
                  <button
                    type="button"
                    onClick={returnToScanning}
                    className="w-full h-9 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold"
                  >
                    Scan Next Student
                  </button>
                </div>
              </div>
            )}

            {/* Consent Blocked Overlay */}
            {phase === 'consent_blocked' && (
              <div className="absolute inset-0 bg-[#161F30]/75 backdrop-blur-[2px] flex items-center justify-center p-4 z-20">
                <div className="w-full max-w-sm rounded-2xl bg-white border border-amber-200 p-5 shadow-xl text-center space-y-3">
                  <div className="w-11 h-11 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                    <ShieldAlert className="w-6 h-6" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-bold text-[#263247]">
                      Photo Consent Required
                    </h2>
                    {activeVerification && (
                      <p className="text-xs font-medium text-[#526077] mt-0.5">
                        {activeVerification.student.fullName} ·{' '}
                        {activeVerification.student.className} -{' '}
                        {activeVerification.student.divisionName}
                      </p>
                    )}
                    <p className="text-xs text-[#64748B] mt-2">
                      {statusMessage ||
                        'Photo consent is not on file. Attendance was not marked Present.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={returnToScanning}
                    className="w-full h-9 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold"
                  >
                    Continue Scanning Next Student
                  </button>
                </div>
              </div>
            )}

            {/* Capture / Save Error Overlay */}
            {phase === 'capture_error' && (
              <div className="absolute inset-0 bg-[#161F30]/75 backdrop-blur-[2px] flex items-center justify-center p-4 z-20">
                <div className="w-full max-w-sm rounded-2xl bg-white border border-red-200 p-5 shadow-xl text-center space-y-3">
                  <div className="w-11 h-11 rounded-2xl bg-red-50 text-[#D64B4B] flex items-center justify-center mx-auto">
                    <XCircle className="w-6 h-6" />
                  </div>
                  <div>
                    <h2 className="font-display text-base font-bold text-[#263247]">
                      Attendance Not Marked
                    </h2>
                    {activeVerification && (
                      <p className="text-xs font-medium text-[#526077] mt-0.5">
                        {activeVerification.student.fullName} ·{' '}
                        {activeVerification.student.className} -{' '}
                        {activeVerification.student.divisionName}
                      </p>
                    )}
                    <p className="text-xs text-[#64748B] mt-2">
                      {statusMessage ||
                        'Photo capture failed. Attendance is only marked Present after a photo is saved.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRetryCapture}
                      className="flex-1 h-9 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold"
                    >
                      Retry Photo
                    </button>
                    <button
                      type="button"
                      onClick={returnToScanning}
                      className="flex-1 h-9 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#526077] text-xs font-semibold"
                    >
                      Resume Scan
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Paused Overlay (Camera stays active) */}
            {phase === 'paused' && cameraState === 'active' && (
              <div className="absolute inset-0 bg-[#161F30]/60 backdrop-blur-[2px] flex flex-col items-center justify-center p-4 text-center gap-3 z-20">
                <div className="w-12 h-12 rounded-2xl bg-white/15 text-white flex items-center justify-center">
                  <Pause className="w-6 h-6" />
                </div>
                <div className="text-white">
                  <div className="font-display text-base font-bold">Scanning Paused</div>
                  <p className="text-xs text-white/80 mt-0.5">
                    Camera remains active and ready when you resume.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className="h-10 px-5 rounded-xl bg-[#55BFA5] hover:bg-[#46AD94] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume Scanning</span>
                </button>
              </div>
            )}

            {/* Camera Starting Overlay */}
            {cameraState === 'starting' && (
              <div className="absolute inset-0 bg-[#161F30] flex flex-col items-center justify-center text-white gap-2 z-30">
                <Loader2 className="w-7 h-7 animate-spin text-[#5B8DEF]" />
                <span className="text-xs font-medium text-white/85">Starting camera...</span>
              </div>
            )}

            {/* Camera Error Overlay */}
            {cameraState === 'error' && (
              <div className="absolute inset-0 bg-[#161F30] flex flex-col items-center justify-center p-6 text-center gap-3 z-30">
                <div className="w-12 h-12 rounded-2xl bg-red-500/15 text-red-300 flex items-center justify-center">
                  <Camera className="w-6 h-6" />
                </div>
                <div className="max-w-sm">
                  <div className="font-display text-base font-bold text-white">
                    Camera Unavailable
                  </div>
                  <p className="text-xs text-white/75 mt-1">{cameraError}</p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void startCamera(selectedFacing, selectedDeviceId || undefined)}
                    className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectFacing(selectedFacing === 'environment' ? 'user' : 'environment')
                    }
                    className="h-9 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 border border-white/20"
                  >
                    <SwitchCamera className="w-3.5 h-3.5" />
                    <span>Try Other Camera</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {cameraNote && (
            <div className="px-4 py-2 bg-[#F8FAFF] border-t border-[#EDF2FC] text-[11px] text-[#64748B]">
              {cameraNote}
            </div>
          )}

          {/* Fallback QR Input & Privacy Strip */}
          <div className="px-4 py-3 border-t border-[#EDF2FC] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowManualEntry((prev) => !prev)}
                className="text-xs font-medium text-[#526077] hover:text-[#263247] inline-flex items-center gap-1.5"
              >
                <Keyboard className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Manual QR token or image upload</span>
                {showManualEntry ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>

              <div className="flex items-center gap-1.5 text-[11px] text-[#64748B]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#55BFA5] shrink-0" />
                <span>
                  Consent: {requirePhotoConsent ? 'Required' : 'Optional'} · Retained{' '}
                  {photoRetentionDays}d · Staff only
                </span>
              </div>
            </div>

            {showManualEntry && (
              <form onSubmit={handleManualSubmit} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="Enter or paste student QR pass token"
                  className="flex-1 h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
                <button
                  type="submit"
                  disabled={!manualToken.trim() || (phase !== 'scanning' && phase !== 'paused')}
                  className="h-9 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
                >
                  Verify Pass
                </button>
                <label className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-[#F8FAFF] hover:bg-white text-[#526077] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload QR</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleQrImageUpload}
                    className="sr-only"
                  />
                </label>
              </form>
            )}
          </div>
        </div>

        {/* Status & Session History Column */}
        <div className="lg:col-span-5 space-y-4">
          {/* Session Counters */}
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-white border border-[#E5ECF8] rounded-2xl p-3 shadow-xs">
              <div className="text-[11px] font-medium text-[#64748B]">Checked In</div>
              <div className="font-display text-2xl font-bold text-emerald-600 tabular-nums mt-0.5">
                {stats.checkedIn}
              </div>
            </div>
            <div className="bg-white border border-[#E5ECF8] rounded-2xl p-3 shadow-xs">
              <div className="text-[11px] font-medium text-[#64748B]">Checked Out</div>
              <div className="font-display text-2xl font-bold text-[#5B8DEF] tabular-nums mt-0.5">
                {stats.checkedOut}
              </div>
            </div>
            <div className="bg-white border border-[#E5ECF8] rounded-2xl p-3 shadow-xs">
              <div className="text-[11px] font-medium text-[#64748B]">Alerts</div>
              <div className="font-display text-2xl font-bold text-[#526077] tabular-nums mt-0.5">
                {stats.issues}
              </div>
            </div>
          </div>

          {/* Latest Scan Result */}
          <div className="bg-white border border-[#E5ECF8] rounded-2xl p-4 shadow-xs space-y-3">
            <h2 className="font-display text-sm font-bold text-[#263247]">Latest Scan Result</h2>
            {lastOutcome ? (
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-display text-base font-bold text-[#263247] truncate">
                      {lastOutcome.studentName}
                    </div>
                    <div className="text-xs text-[#64748B]">
                      {lastOutcome.classLabel}
                      {lastOutcome.rollNumber !== '—' ? ` · Roll ${lastOutcome.rollNumber}` : ''}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-lg border ${outcomeBadgeClass(
                      lastOutcome.eventType
                    )}`}
                  >
                    {lastOutcome.statusLabel}
                  </span>
                </div>
                <p className="text-xs text-[#526077] leading-relaxed">{lastOutcome.message}</p>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#EDF2FC] text-[11px] text-[#64748B]">
                  <span className="font-mono">{lastOutcome.timestamp}</span>
                  {lastOutcome.smsSummary && <span>{lastOutcome.smsSummary}</span>}
                </div>
              </div>
            ) : (
              <div className="py-5 text-center text-xs text-[#64748B]">
                No scans yet in this session. Point the camera at a student QR ID card to begin.
              </div>
            )}
          </div>

          {/* Recent Session History */}
          <div className="bg-white border border-[#E5ECF8] rounded-2xl p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-bold text-[#263247]">Recent Scans</h2>
              {sessionLog.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSessionLog([])}
                  className="text-[11px] font-medium text-[#64748B] hover:text-[#263247]"
                >
                  Clear list
                </button>
              )}
            </div>

            {sessionLog.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#64748B]">
                Scanned students will appear here as you mark attendance.
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-[#EDF2FC] pr-1">
                {sessionLog.map((item) => (
                  <div key={item.id} className="py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#263247] truncate">
                        {item.studentName}
                      </div>
                      <div className="text-[11px] text-[#64748B] truncate">
                        {item.classLabel}
                        {item.rollNumber !== '—' ? ` · Roll ${item.rollNumber}` : ''}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`inline-block text-[10.5px] font-semibold px-1.5 py-0.5 rounded-md border ${outcomeBadgeClass(
                          item.eventType
                        )}`}
                      >
                        {item.statusLabel}
                      </span>
                      <div className="font-mono text-[10px] text-[#64748B] mt-0.5">
                        {item.timestamp}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
