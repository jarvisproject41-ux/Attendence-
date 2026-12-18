import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  KeyRound,
  RefreshCw,
  Save,
  Send,
  Settings as SettingsIcon,
  Smartphone,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { displayInstituteName, useBranding } from '../lib/branding.tsx';
import { WebsiteBrandingSection } from './WebsiteBrandingSection.tsx';
import type {
  AndroidGatewayConnectionMode,
  FirebaseStatusReport,
  FirebaseSyncSummary,
  OrganizationInfo,
  OrganizationSettings,
  SmsProviderEnvStatus,
  SmsSettings,
} from '../types.ts';

interface SettingsViewProps {
  organization: OrganizationInfo | null;
  onUpdated: (org: OrganizationInfo) => void;
  onDataChanged: () => void;
  onOpenSheets: () => void;
}

const DEFAULT_SETTINGS: OrganizationSettings = {
  allowStudentHistory: true,
  requirePhotoConsent: true,
  photoRetentionDays: 365,
  allowManualCheckInByTeacher: true,
  qrPassExpiryDays: 365,
  defaultCheckInCutoff: '09:30',
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  organization,
  onUpdated,
  onDataChanged,
  onOpenSheets,
}) => {
  const { branding, refreshBranding } = useBranding();
  const [name, setName] = useState(displayInstituteName(organization?.name, branding));
  const [academicYear, setAcademicYear] = useState(organization?.academicYear || '2026-2027');
  const [settings, setSettings] = useState<OrganizationSettings>(
    organization?.settings || DEFAULT_SETTINGS
  );
  const [saving, setSaving] = useState(false);
  const [rosterBusy, setRosterBusy] = useState(false);
  const [confirmClearRoster, setConfirmClearRoster] = useState(false);
  const [purgingPhotos, setPurgingPhotos] = useState(false);
  const [confirmPurgePhotos, setConfirmPurgePhotos] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Simple Personal SIM SMS Gateway state
  const [smsSettings, setSmsSettings] = useState<SmsSettings | null>(null);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [adminMobileNumber, setAdminMobileNumber] = useState('');
  const [countryCode, setCountryCode] = useState('+91');
  const [parentNotificationsEnabled, setParentNotificationsEnabled] = useState(true);
  const [adminNotificationsEnabled, setAdminNotificationsEnabled] = useState(false);
  const [connectionMode, setConnectionMode] =
    useState<AndroidGatewayConnectionMode>('agent_polling');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [smsLoading, setSmsLoading] = useState(true);
  const [smsSaving, setSmsSaving] = useState(false);
  const [smsTesting, setSmsTesting] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [revealedGatewayKey, setRevealedGatewayKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [showSetupGuide, setShowSetupGuide] = useState(false);

  // Firebase Firestore cloud database state
  const [firebaseStatus, setFirebaseStatus] = useState<FirebaseStatusReport | null>(null);
  const [firebaseLoading, setFirebaseLoading] = useState(false);
  const [firebaseSyncing, setFirebaseSyncing] = useState(false);
  const [firebaseRestoring, setFirebaseRestoring] = useState(false);
  const [confirmRestoreCloud, setConfirmRestoreCloud] = useState(false);

  useEffect(() => {
    if (organization) {
      setName(displayInstituteName(organization.name, branding));
      setAcademicYear(organization.academicYear);
      setSettings({ ...DEFAULT_SETTINGS, ...(organization.settings || {}) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organization]);

  const hydrateSmsForm = useCallback((s: SmsSettings) => {
    setSmsSettings(s);
    setSmsEnabled(s.enabled);
    setAdminMobileNumber(s.adminMobileNumber || '');
    setCountryCode(s.countryCode || '+91');
    setParentNotificationsEnabled(s.parentNotificationsEnabled ?? true);
    setAdminNotificationsEnabled(s.adminNotificationsEnabled ?? false);
    setConnectionMode(s.androidGatewayConnectionMode || 'agent_polling');
    setEndpointUrl(s.androidGatewayEndpointUrl || '');
  }, []);

  const loadSmsGatewaySettings = useCallback(async () => {
    setSmsLoading(true);
    try {
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings');
      hydrateSmsForm(res.settings);
    } catch {
      // Ignore silent preload failure; surfaced if user saves
    } finally {
      setSmsLoading(false);
    }
  }, [hydrateSmsForm]);

  const loadFirebaseStatus = useCallback(async (probe = false) => {
    setFirebaseLoading(true);
    try {
      const res = await apiRequest<{ status: FirebaseStatusReport }>(
        `/api/system/firebase/status${probe ? '?probe=1' : ''}`
      );
      setFirebaseStatus(res.status);
    } catch {
      // Ignore silent preload failure; surfaced on manual action
    } finally {
      setFirebaseLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSmsGatewaySettings();
    loadFirebaseStatus(false);
  }, [loadSmsGatewaySettings, loadFirebaseStatus]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ organization: OrganizationInfo }>('/api/system/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: name.trim(),
          academicYear: academicYear.trim(),
          settings,
        }),
      });
      onUpdated(res.organization);
      void refreshBranding();
      setMessage('Settings saved successfully.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSmsSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSmsSaving(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: smsEnabled,
          gatewayProvider: smsSettings?.gatewayProvider || 'android_sim',
          adminMobileNumber: adminMobileNumber.trim(),
          countryCode: countryCode.trim() || '+91',
          parentNotificationsEnabled,
          adminNotificationsEnabled,
          androidGatewayConnectionMode: connectionMode,
          androidGatewayEndpointUrl: endpointUrl.trim(),
        }),
      });
      hydrateSmsForm(res.settings);
      setMessage('Personal SIM SMS Gateway settings saved successfully.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save SMS gateway settings');
    } finally {
      setSmsSaving(false);
    }
  };

  const handleGenerateGatewayKey = async () => {
    setKeyBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ gatewayKey: string; settings: SmsSettings }>(
        '/api/sms/android-gateway/generate-token',
        { method: 'POST' }
      );
      setRevealedGatewayKey(res.gatewayKey);
      hydrateSmsForm(res.settings);
      setCopiedKey(false);
      setShowSetupGuide(true);
      setMessage('New Android SMS Gateway Key generated. Copy it now before leaving this page.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to generate gateway key');
    } finally {
      setKeyBusy(false);
    }
  };

  const handleCopyKey = async () => {
    if (!revealedGatewayKey) return;
    try {
      await navigator.clipboard.writeText(revealedGatewayKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSendTestSms = async () => {
    setSmsTesting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        notification: { status: string; recipientPhone: string; errorMessage?: string };
      }>('/api/sms/test', { method: 'POST' });
      await loadSmsGatewaySettings();
      if (res.notification.status === 'failed') {
        setError(res.notification.errorMessage || 'Test SMS failed.');
      } else if (res.notification.status === 'pending') {
        setMessage(
          `Test SMS queued as Pending for ${res.notification.recipientPhone}. Your Android SIM phone will send it as soon as it polls.`
        );
      } else {
        setMessage(`Test SMS ${res.notification.status} to ${res.notification.recipientPhone}.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send test SMS');
    } finally {
      setSmsTesting(false);
    }
  };

  const handleLoadRoster = async () => {
    setRosterBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ seeded?: boolean; message?: string }>(
        '/api/system/demo/seed',
        { method: 'POST' }
      );
      onDataChanged();
      setMessage(
        res.message ||
          '50 complete student records across Class 1 to Class 10 (Sections A, B, C) are loaded.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load student roster');
    } finally {
      setRosterBusy(false);
    }
  };

  const handleClearRoster = async () => {
    setRosterBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/api/system/demo/clear', { method: 'DELETE' });
      setConfirmClearRoster(false);
      onDataChanged();
      setMessage('Sample student roster records have been removed.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clear sample student records');
    } finally {
      setRosterBusy(false);
    }
  };

  const handlePurgeExpiredPhotos = async () => {
    setPurgingPhotos(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        purgedCount: number;
        retentionDays: number;
        cutoffDate: string;
      }>('/api/attendance/photos/purge-expired', { method: 'POST' });
      setConfirmPurgePhotos(false);
      setMessage(
        res.purgedCount > 0
          ? `Removed ${res.purgedCount} expired verification photo(s) older than ${res.retentionDays} days (before ${res.cutoffDate}). Attendance records were preserved.`
          : `No verification photos are older than ${res.retentionDays} days (before ${res.cutoffDate}).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to purge expired verification photos');
    } finally {
      setPurgingPhotos(false);
    }
  };

  const handleSyncFirebase = async () => {
    setFirebaseSyncing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        sync: FirebaseSyncSummary;
        migration: FirebaseSyncSummary;
        status: FirebaseStatusReport;
      }>('/api/system/firebase/sync', { method: 'POST' });
      setFirebaseStatus(res.status);
      const written = res.sync.synced + res.migration.synced;
      const skipped = res.migration.skipped;
      const photos = res.sync.photosUploaded + res.migration.photosUploaded;
      const failed = res.sync.failed + res.migration.failed;
      if (res.migration.quotaExceeded || res.sync.quotaExceeded) {
        setError(
          res.migration.error ||
            res.sync.error ||
            'Firestore daily free-tier quota exceeded. Please try again after reset.'
        );
      } else if (failed > 0) {
        setError(
          `Synced ${written} records (${skipped} already in cloud), but ${failed} failed: ${
            res.sync.error || res.migration.error || 'Check database rules and permissions.'
          }`
        );
      } else {
        setMessage(
          `Firebase sync complete: ${written} records written, ${skipped} already up to date, ${photos} photos uploaded.`
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to synchronize with Firebase Firestore');
    } finally {
      setFirebaseSyncing(false);
    }
  };

  const handleRestoreFirebase = async () => {
    setFirebaseRestoring(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        hydration: { totalRestored: number };
        status: FirebaseStatusReport;
      }>('/api/system/firebase/restore', { method: 'POST' });
      setConfirmRestoreCloud(false);
      setFirebaseStatus(res.status);
      onDataChanged();
      setMessage(
        `Restored ${res.hydration.totalRestored} records from Firebase Firestore without deleting local-only records.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to restore from Firebase Firestore');
    } finally {
      setFirebaseRestoring(false);
    }
  };

  const gwStatus = smsSettings?.androidGatewayStatus;
  const originBase = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center shrink-0">
          <SettingsIcon className="w-5 h-5" />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-[#263247]">Settings</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Configure website branding, school details, attendance verification policies, personal
            SIM SMS gateway, and school student roster data.
          </p>
        </div>
      </div>

      <WebsiteBrandingSection
        onOrganizationUpdated={(org) => {
          onUpdated(org);
          setName(org.name);
        }}
      />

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

      <form onSubmit={handleSave} className="dp-card p-5 space-y-5">
        <div>
          <h2 className="font-display text-sm font-bold text-[#263247]">School & Academic Cycle</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                School / Institution Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Academic Year
              </label>
              <input
                type="text"
                required
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                placeholder="2026-2027"
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>
        </div>

        <div className="pt-4 border-t border-[#EDF2FC]">
          <h2 className="font-display text-sm font-bold text-[#263247]">
            Attendance & Privacy Policies
          </h2>
          <div className="space-y-3 mt-3">
            <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
              <input
                type="checkbox"
                checked={settings.requirePhotoConsent}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, requirePhotoConsent: e.target.checked }))
                }
                className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
              />
              <span>
                <strong className="font-semibold text-[#263247] block">
                  Require explicit photo consent before enrollment
                </strong>
                Ensures student or guardian consent is recorded prior to storing verification photos.
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowManualCheckInByTeacher}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    allowManualCheckInByTeacher: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
              />
              <span>
                <strong className="font-semibold text-[#263247] block">
                  Allow manual register check-in by authorized teachers
                </strong>
                Permits teachers with mark permission to toggle attendance directly from the class
                register.
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowStudentHistory}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, allowStudentHistory: e.target.checked }))
                }
                className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
              />
              <span>
                <strong className="font-semibold text-[#263247] block">
                  Show attendance history in Student Portal
                </strong>
                Allows signed-in students to review their daily attendance status logs.
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Default Check-in Cutoff
              </label>
              <input
                type="time"
                value={settings.defaultCheckInCutoff}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, defaultCheckInCutoff: e.target.value }))
                }
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                QR Pass Expiry (days)
              </label>
              <input
                type="number"
                min={1}
                max={1825}
                value={settings.qrPassExpiryDays}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    qrPassExpiryDays: Number(e.target.value) || 365,
                  }))
                }
                className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Photo Retention (days)
              </label>
              <input
                type="number"
                min={30}
                max={3650}
                value={settings.photoRetentionDays}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    photoRetentionDays: Number(e.target.value) || 365,
                  }))
                }
                className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EDF2FC] bg-[#F8FAFF] px-3 py-2 text-xs text-[#64748B]">
            <span>
              Verification photos are restricted to authorized school staff and retained for{' '}
              <strong className="font-semibold text-[#263247]">
                {organization?.settings?.photoRetentionDays ?? settings.photoRetentionDays} days
              </strong>
              .
            </span>
            {confirmPurgePhotos ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={purgingPhotos}
                  onClick={() => void handlePurgeExpiredPhotos()}
                  className="h-8 px-3 rounded-lg bg-[#D64B4B] hover:bg-[#C03E3E] text-white font-semibold disabled:opacity-50"
                >
                  {purgingPhotos ? 'Removing...' : 'Confirm Purge'}
                </button>
                <button
                  type="button"
                  disabled={purgingPhotos}
                  onClick={() => setConfirmPurgePhotos(false)}
                  className="h-8 px-2.5 rounded-lg border border-[#DCE5F5] bg-white text-[#526077] hover:text-[#263247]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmPurgePhotos(true)}
                className="h-8 px-3 rounded-lg border border-[#DCE5F5] bg-white text-[#526077] hover:text-[#263247] hover:border-[#5B8DEF] inline-flex items-center gap-1.5 font-medium"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Purge Expired Photos</span>
              </button>
            )}
          </div>
        </div>

        <div className="pt-4 border-t border-[#EDF2FC] flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Settings'}</span>
          </button>
        </div>
      </form>

      {/* Simple Personal SIM SMS Gateway Section */}
      <form onSubmit={handleSaveSmsSettings} className="dp-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[#55BFA5]/15 text-[#2E856F] flex items-center justify-center shrink-0 mt-0.5">
              <Smartphone className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display text-sm font-bold text-[#263247]">
                  Simple Personal SMS Gateway
                </h2>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                    smsEnabled
                      ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                      : 'bg-[#F1F5FF] text-[#64748B]'
                  }`}
                >
                  {smsEnabled ? 'Automatic SMS Enabled' : 'Automatic SMS Disabled'}
                </span>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Send automatic check-in and check-out SMS through an authorized Android phone&apos;s
                personal SIM card — no DLT registration or MSG91 key required.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadSmsGatewaySettings}
            title="Refresh SMS gateway status"
            className="h-8 px-2.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#5B8DEF] inline-flex items-center gap-1.5 self-start shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${smsLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Status</span>
          </button>
        </div>

        {/* Live Gateway Status Strip */}
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2">
            {gwStatus?.online ? (
              <Wifi className="w-4 h-4 text-[#2E856F] shrink-0 mt-0.5" />
            ) : (
              <WifiOff className="w-4 h-4 text-[#9F7A14] shrink-0 mt-0.5" />
            )}
            <div className="text-xs">
              <div className="font-semibold text-[#263247] flex flex-wrap items-center gap-2">
                <span>SMS Gateway Status:</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                    gwStatus?.state === 'online'
                      ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                      : gwStatus?.state === 'ready'
                        ? 'bg-[#5B8DEF]/12 text-[#4373D6]'
                        : gwStatus?.state === 'offline' || gwStatus?.state === 'waiting'
                          ? 'bg-[#F4CE62]/25 text-[#8A6709]'
                          : 'bg-[#F1F5FF] text-[#64748B]'
                  }`}
                >
                  {gwStatus?.label || (smsLoading ? 'Checking...' : 'Not Paired')}
                </span>
                {gwStatus?.deviceName && (
                  <span className="text-[11px] font-mono text-[#64748B]">
                    Device: {gwStatus.deviceName}
                    {typeof gwStatus.battery === 'number' ? ` (${gwStatus.battery}%)` : ''}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#64748B] mt-0.5">
                {gwStatus?.detail ||
                  'Connect an Android phone running an authorized SMS gateway companion to dispatch SMS via its SIM.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowSetupGuide((v) => !v)}
            className="text-[11px] font-semibold text-[#5B8DEF] hover:underline self-start sm:self-center shrink-0"
          >
            {showSetupGuide ? 'Hide Setup Guide' : 'Android Setup Guide'}
          </button>
        </div>

        {/* Core Admin Settings Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[#263247] mb-1">
              Admin Mobile Number
            </label>
            <input
              type="tel"
              value={adminMobileNumber}
              onChange={(e) => setAdminMobileNumber(e.target.value)}
              placeholder="e.g., 9876543210 or +919876543210"
              className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
            />
            <p className="text-[11px] text-[#64748B] mt-1">
              Used for Admin check-in/out alerts and gateway verification tests.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#263247] mb-1">
              Country Code
            </label>
            <input
              type="text"
              value={countryCode}
              onChange={(e) => setCountryCode(e.target.value)}
              placeholder="+91"
              className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
            />
            <p className="text-[11px] text-[#64748B] mt-1">Default +91 (India)</p>
          </div>
        </div>

        {/* Independent Notification & Automation Toggles */}
        <div className="space-y-2.5 pt-2 border-t border-[#EDF2FC]">
          <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
            <input
              type="checkbox"
              checked={smsEnabled}
              onChange={(e) => setSmsEnabled(e.target.checked)}
              className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
            />
            <span>
              <strong className="font-semibold text-[#263247] block">
                Enable Automatic Attendance SMS
              </strong>
              Automatically triggers check-in and check-out SMS immediately after attendance is
              saved to the database.
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
            <input
              type="checkbox"
              checked={parentNotificationsEnabled}
              onChange={(e) => setParentNotificationsEnabled(e.target.checked)}
              className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
            />
            <span>
              <strong className="font-semibold text-[#263247] block">
                Parent SMS Notifications
              </strong>
              Send check-in and check-out messages to each student&apos;s own registered parent
              mobile number.
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-xs text-[#64748B] cursor-pointer">
            <input
              type="checkbox"
              checked={adminNotificationsEnabled}
              onChange={(e) => setAdminNotificationsEnabled(e.target.checked)}
              className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
            />
            <span>
              <strong className="font-semibold text-[#263247] block">
                Admin Mobile Notifications (Independent)
              </strong>
              Also send check-in and check-out alerts to your configured Admin Mobile Number above.
            </span>
          </label>
        </div>

        {/* Android Connection Mode */}
        <div className="pt-3 border-t border-[#EDF2FC] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-[#263247]">
                Android SIM Phone Connection Mode
              </div>
              <div className="text-[11px] text-[#64748B]">
                Choose Polling Mode if your Android phone uses mobile data/Wi-Fi without a public IP.
              </div>
            </div>
            <select
              value={connectionMode}
              onChange={(e) => setConnectionMode(e.target.value as AndroidGatewayConnectionMode)}
              className="h-8.5 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
            >
              <option value="agent_polling">Android Polling Agent (Recommended)</option>
              <option value="http_push">Direct HTTP Push URL</option>
            </select>
          </div>

          {connectionMode === 'agent_polling' ? (
            <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-[#263247]">
                  <span className="font-semibold">Gateway Device Key: </span>
                  <span className="font-mono text-[#64748B]">
                    {smsSettings?.androidGatewayTokenConfigured
                      ? 'Active (Hashed on Server)'
                      : 'Not generated yet'}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={keyBusy}
                  onClick={handleGenerateGatewayKey}
                  className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-semibold text-[#5B8DEF] inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>
                    {keyBusy
                      ? 'Generating...'
                      : smsSettings?.androidGatewayTokenConfigured
                        ? 'Rotate Gateway Key'
                        : 'Generate Gateway Key'}
                  </span>
                </button>
              </div>

              {revealedGatewayKey && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 space-y-1.5">
                  <div className="text-[11px] font-semibold text-amber-900">
                    Copy this Gateway Key into your Android SMS Gateway phone app now — it will not
                    be shown again:
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-amber-200 text-xs font-mono text-[#263247] break-all">
                      {revealedGatewayKey}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyKey}
                      className="h-8 px-2.5 rounded-lg bg-white border border-amber-200 text-xs font-semibold text-[#263247] inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedKey ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#2E856F]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Android SMS Gateway HTTP Endpoint URL
              </label>
              <input
                type="url"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://your-android-gateway-tunnel.example/send"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
              <p className="text-[11px] text-[#64748B] mt-1">
                Server sends POST JSON ({`{ to, message, idempotencyKey }`}) here. Optional server
                env <code>ANDROID_SMS_GATEWAY_TOKEN</code> is sent as a Bearer header.
              </p>
            </div>
          )}

          {showSetupGuide && (
            <div className="p-3.5 rounded-xl border border-[#DCE5F5] bg-[#F8FAFF] text-[11.5px] text-[#475569] space-y-1.5">
              <div className="font-semibold text-[#263247]">
                How to Connect Your Android Personal SIM Phone
              </div>
              <ol className="list-decimal pl-4 space-y-1 leading-relaxed">
                <li>
                  Web servers cannot access a physical SIM directly — install/run an authorized
                  Android SMS gateway app or companion script on an Android phone with an active SIM
                  and grant <strong>SEND_SMS</strong> permission.
                </li>
                <li>
                  Disable Android battery optimization for the gateway app so background polling stays
                  online and check your carrier daily SMS limit.
                </li>
                <li>
                  In <strong>Polling Mode</strong>, configure your Android companion to send{' '}
                  <code>Authorization: Bearer &lt;GATEWAY_KEY&gt;</code> to:
                  <div className="font-mono text-[10.5px] bg-white border border-[#E5ECF8] rounded-lg p-2 mt-1 space-y-0.5 break-all">
                    <div>Heartbeat: POST {originBase}/api/sms/android-gateway/heartbeat</div>
                    <div>Fetch Queue: POST {originBase}/api/sms/android-gateway/poll</div>
                    <div>
                      Confirm Send: POST {originBase}/api/sms/android-gateway/report ({`{ id, status }`}
                      )
                    </div>
                  </div>
                </li>
                <li>
                  If the Android phone goes offline, queued SMS remain safely in{' '}
                  <strong>Pending</strong> status without falsely showing as Sent.
                </li>
              </ol>
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[#EDF2FC] flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={smsTesting || !adminMobileNumber.trim()}
            onClick={handleSendTestSms}
            className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-semibold text-[#263247] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5 text-[#5B8DEF]" />
            <span>{smsTesting ? 'Sending Test...' : 'Send Test SMS to Admin'}</span>
          </button>

          <button
            type="submit"
            disabled={smsSaving}
            className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{smsSaving ? 'Saving SMS...' : 'Save SMS Gateway Settings'}</span>
          </button>
        </div>
      </form>

      <div className="dp-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-sm font-bold text-[#263247] flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-[#55BFA5]" />
            <span>Google Sheets Integration</span>
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Connect Google Drive and Google Sheets via OAuth to import rosters and sync attendance.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSheets}
          className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-semibold text-[#5B8DEF] shrink-0"
        >
          Configure Sheets
        </button>
      </div>

      <div className="dp-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center shrink-0 mt-0.5">
              <Cloud className="w-4 h-4" />
            </span>
            <div>
              <h2 className="font-display text-sm font-bold text-[#263247]">
                Cloud Database (Firebase Firestore)
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                Permanent cloud persistence for students, attendance, teachers, schedules, SMS
                history, notices, and school settings across refreshes and redeployments.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={firebaseLoading}
            onClick={() => loadFirebaseStatus(true)}
            className="h-8 px-2.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#5B8DEF] inline-flex items-center gap-1.5 self-start shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${firebaseLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div className="p-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70">
            <div className="text-[11px] text-[#64748B]">Project &amp; Database</div>
            <div className="font-mono text-[11px] text-[#263247] break-all mt-0.5">
              {firebaseStatus?.projectId || 'Not configured'}
            </div>
            {firebaseStatus?.firestoreDatabaseId && (
              <div className="font-mono text-[10.5px] text-[#64748B] break-all">
                DB: {firebaseStatus.firestoreDatabaseId}
              </div>
            )}
          </div>
          <div className="p-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70">
            <div className="text-[11px] text-[#64748B]">Records &amp; Last Sync</div>
            <div className="text-[#263247] font-semibold mt-0.5">
              {firebaseStatus ? firebaseStatus.localRowTotal : '—'} local records ·{' '}
              {firebaseStatus ? firebaseStatus.pendingChanges : '—'} pending
            </div>
            <div className="text-[11px] text-[#64748B]">
              {firebaseStatus?.lastSyncedAt
                ? `Last synced: ${new Date(firebaseStatus.lastSyncedAt).toLocaleString()}`
                : 'Not migrated to cloud yet'}
            </div>
          </div>
        </div>

        <div className="text-xs text-[#64748B] space-y-1.5">
          <div>
            <span className="font-semibold text-[#263247]">Photo Storage: </span>
            {firebaseStatus?.storageBucketStatus === 'not_enabled' ? (
              <span>
                Firebase Storage is not enabled yet ({firebaseStatus.pendingPhotos} photos kept
                safely on the server). Enable Storage (click <strong>Get Started</strong>) in
                Firebase Console and publish <code>storage.rules</code>, then click{' '}
                <strong>Sync &amp; Migrate Now</strong>.
              </span>
            ) : firebaseStatus ? (
              <span>
                {firebaseStatus.uploadedPhotos} uploaded, {firebaseStatus.pendingPhotos} pending
                upload
              </span>
            ) : (
              <span>Checking...</span>
            )}
          </div>

          {firebaseStatus && !firebaseStatus.hasActiveFirebaseSession && (
            <div className="p-2.5 rounded-xl border border-[#DCE5F5] bg-[#F8FAFF] text-[11.5px] text-[#475569]">
              Sign in with Google to sync changes and migrate existing records to Firebase
              Firestore.
            </div>
          )}

          {firebaseStatus?.quotaExceeded && (
            <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50 text-[11.5px] text-amber-900">
              {firebaseStatus.lastError ||
                'Firestore daily free-tier quota exceeded. Changes remain queued locally until quota resets.'}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={
              firebaseSyncing ||
              firebaseRestoring ||
              !firebaseStatus?.configured ||
              !firebaseStatus?.hasActiveFirebaseSession
            }
            onClick={handleSyncFirebase}
            className="h-9 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 shadow-xs"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{firebaseSyncing ? 'Syncing...' : 'Sync & Migrate Now'}</span>
          </button>

          {!confirmRestoreCloud ? (
            <button
              type="button"
              disabled={
                firebaseSyncing ||
                firebaseRestoring ||
                !firebaseStatus?.configured ||
                !firebaseStatus?.hasActiveFirebaseSession
              }
              onClick={() => setConfirmRestoreCloud(true)}
              className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Restore from Cloud</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={firebaseRestoring}
                onClick={handleRestoreFirebase}
                className="h-9 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
              >
                {firebaseRestoring ? 'Restoring...' : 'Confirm Restore from Cloud'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmRestoreCloud(false)}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs text-[#64748B] hover:bg-[#F8FAFF]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="dp-card p-5 space-y-3">
        <div>
          <h2 className="font-display text-sm font-bold text-[#263247] flex items-center gap-2">
            <Database className="w-4 h-4 text-[#A78BFA]" />
            <span>School Student Roster</span>
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Populate 50 complete student records across Class 1 to Class 10 (Sections A, B, and C)
            with individual portraits, parent details, and QR passes. External SMS stays paused on
            sample records until an administrator updates and verifies their parent contact number.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={rosterBusy}
            onClick={handleLoadRoster}
            className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] disabled:opacity-50"
          >
            Load 50 Student Records
          </button>

          {!confirmClearRoster ? (
            <button
              type="button"
              disabled={rosterBusy}
              onClick={() => setConfirmClearRoster(true)}
              className="h-9 px-3.5 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Sample Records</span>
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={rosterBusy}
                onClick={handleClearRoster}
                className="h-9 px-3.5 rounded-xl bg-[#EF6B6B] hover:bg-[#DC5555] text-white text-xs font-semibold disabled:opacity-50"
              >
                Confirm Clear Sample Roster
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearRoster(false)}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] text-xs text-[#64748B] hover:bg-[#F8FAFF]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
