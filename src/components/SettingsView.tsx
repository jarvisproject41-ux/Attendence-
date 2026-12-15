import React, { useEffect, useState } from 'react';
import { Database, FileSpreadsheet, Save, Settings as SettingsIcon, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { OrganizationInfo, OrganizationSettings } from '../types.ts';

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
  const [name, setName] = useState(organization?.name || 'DataPilot Academy');
  const [academicYear, setAcademicYear] = useState(organization?.academicYear || '2026-2027');
  const [settings, setSettings] = useState<OrganizationSettings>(
    organization?.settings || DEFAULT_SETTINGS
  );
  const [saving, setSaving] = useState(false);
  const [rosterBusy, setRosterBusy] = useState(false);
  const [confirmClearRoster, setConfirmClearRoster] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (organization) {
      setName(organization.name);
      setAcademicYear(organization.academicYear);
      setSettings({ ...DEFAULT_SETTINGS, ...(organization.settings || {}) });
    }
  }, [organization]);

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
      setMessage('Settings saved successfully.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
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

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center shrink-0">
          <SettingsIcon className="w-5 h-5" />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-[#263247]">Settings</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Configure school details, attendance verification policies, and school student roster data.
          </p>
        </div>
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
