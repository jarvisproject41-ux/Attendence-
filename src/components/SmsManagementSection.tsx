import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FlaskConical,
  MessageSquareText,
  Phone,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  SmsDeliveryStatus,
  SmsEventType,
  SmsGatewayProvider,
  SmsNotificationItem,
  SmsNotificationsSummary,
  SmsProviderEnvStatus,
  SmsSettings,
} from '../types.ts';

const PROVIDER_META: Record<
  SmsGatewayProvider,
  { label: string; envVars: string; note: string }
> = {
  msg91: {
    label: 'MSG91 (Indian DLT Flow)',
    envVars: 'MSG91_AUTH_KEY',
    note: 'Requires TRAI DLT Sender Header and approved Check-in / Check-out DLT Template IDs.',
  },
  fast2sms: {
    label: 'Fast2SMS (Indian DLT Route)',
    envVars: 'FAST2SMS_API_KEY',
    note: 'Uses Indian DLT route with registered Sender ID, Entity ID, and DLT Template IDs.',
  },
  twilio: {
    label: 'Twilio Programmable SMS',
    envVars: 'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN',
    note: 'Optional TWILIO_FROM_NUMBER overrides Sender ID when sending international/E.164 SMS.',
  },
  custom_dlt_webhook: {
    label: 'Custom DLT HTTP Gateway',
    envVars: 'SMS_GATEWAY_URL (optional SMS_GATEWAY_API_KEY)',
    note: 'Posts signed DLT-compliant JSON payloads to your school or aggregator SMS endpoint.',
  },
};

export const SmsManagementSection: React.FC = () => {
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [envStatus, setEnvStatus] = useState<SmsProviderEnvStatus | null>(null);
  const [notifications, setNotifications] = useState<SmsNotificationItem[]>([]);
  const [summary, setSummary] = useState<SmsNotificationsSummary>({
    total: 0,
    checkInCount: 0,
    checkOutCount: 0,
    sent: 0,
    delivered: 0,
    demoOnly: 0,
    failed: 0,
    pending: 0,
  });

  const [eventFilter, setEventFilter] = useState<'all' | SmsEventType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | SmsDeliveryStatus>('all');
  const [search, setSearch] = useState('');
  const [showConfig, setShowConfig] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editable form state
  const [enabled, setEnabled] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [demoSenderNumber, setDemoSenderNumber] = useState('+919810000000');
  const [gatewayProvider, setGatewayProvider] = useState<SmsGatewayProvider>('msg91');
  const [senderId, setSenderId] = useState('DTPILT');
  const [countryCode, setCountryCode] = useState('+91');
  const [dltEntityId, setDltEntityId] = useState('');
  const [dltCheckInTemplateId, setDltCheckInTemplateId] = useState('');
  const [dltCheckOutTemplateId, setDltCheckOutTemplateId] = useState('');
  const [checkInMessageTemplate, setCheckInMessageTemplate] = useState('');
  const [checkOutMessageTemplate, setCheckOutMessageTemplate] = useState('');

  const hydrateForm = useCallback((s: SmsSettings) => {
    setEnabled(s.enabled);
    setDemoMode(Boolean(s.demoMode));
    setDemoSenderNumber(s.demoSenderNumber || '+919810000000');
    setGatewayProvider(s.gatewayProvider);
    setSenderId(s.senderId);
    setCountryCode(s.countryCode || '+91');
    setDltEntityId(s.dltEntityId || '');
    setDltCheckInTemplateId(s.dltCheckInTemplateId || '');
    setDltCheckOutTemplateId(s.dltCheckOutTemplateId || '');
    setCheckInMessageTemplate(s.checkInMessageTemplate);
    setCheckOutMessageTemplate(s.checkOutMessageTemplate);
  }, []);

  const loadSmsData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        eventType: eventFilter,
        status: statusFilter,
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      const [settingsRes, listRes] = await Promise.all([
        apiRequest<{ settings: SmsSettings; providerCredentialsConfigured: SmsProviderEnvStatus }>(
          '/api/sms/settings'
        ),
        apiRequest<{ summary: SmsNotificationsSummary; notifications: SmsNotificationItem[] }>(
          `/api/sms/notifications?${params.toString()}`
        ),
      ]);
      setSettings(settingsRes.settings);
      setEnvStatus(settingsRes.providerCredentialsConfigured);
      hydrateForm(settingsRes.settings);
      setSummary(listRes.summary);
      setNotifications(listRes.notifications);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load SMS management data');
    } finally {
      setLoading(false);
    }
  }, [eventFilter, statusFilter, search, hydrateForm]);

  useEffect(() => {
    loadSmsData();
  }, [loadSmsData]);

  const handleToggleEnabled = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = !enabled;
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({ enabled: next }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      hydrateForm(res.settings);
      setNotice(
        res.settings.enabled
          ? res.settings.demoMode
            ? 'Automatic parent SMS simulation enabled in Demo SMS Mode.'
            : 'Automatic parent Check-in and Check-out SMS notifications enabled.'
          : 'Automatic parent SMS notifications paused.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update SMS toggle');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleDemoMode = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const nextDemo = !demoMode;
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({
          demoMode: nextDemo,
          demoSenderNumber,
          ...(nextDemo ? { enabled: true } : {}),
        }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      hydrateForm(res.settings);
      setNotice(
        res.settings.demoMode
          ? `Demo SMS Mode enabled (Sender: ${res.settings.demoSenderNumber}). Check-in and Check-out messages will be simulated and marked DEMO ONLY.`
          : 'Demo SMS Mode disabled. Real SMS gateway integrations are active for future/live delivery.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to toggle Demo SMS Mode');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDemoNumber = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({
          demoSenderNumber,
        }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      hydrateForm(res.settings);
      setNotice(`Demo Airtel sender number updated to ${res.settings.demoSenderNumber}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update demo Airtel number');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({
          enabled,
          demoMode,
          demoSenderNumber,
          gatewayProvider,
          senderId,
          countryCode,
          dltEntityId,
          dltCheckInTemplateId,
          dltCheckOutTemplateId,
          checkInMessageTemplate,
          checkOutMessageTemplate,
        }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      hydrateForm(res.settings);
      setNotice('SMS settings saved successfully.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save SMS configuration');
    } finally {
      setSaving(false);
    }
  };

  const handleRetry = async (notificationId: number) => {
    setRetryingId(notificationId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ notification: SmsNotificationItem }>(
        `/api/sms/notifications/${notificationId}/retry`,
        { method: 'POST' }
      );
      await loadSmsData();
      if (res.notification.status === 'failed') {
        setError(`Retry failed: ${res.notification.errorMessage || 'Gateway error'}`);
      } else if (res.notification.status === 'demo_only') {
        setNotice(`Simulated SMS #${notificationId} saved as DEMO ONLY.`);
      } else {
        setNotice(`SMS notification #${notificationId} ${res.notification.status} successfully.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to retry SMS notification');
    } finally {
      setRetryingId(null);
    }
  };

  const selectedProviderConfigured = envStatus ? envStatus[gatewayProvider] : false;
  const providerMeta = PROVIDER_META[gatewayProvider];

  return (
    <div className="dp-card p-5 space-y-4">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="w-8 h-8 rounded-xl bg-[#5B8DEF]/15 text-[#5B8DEF] flex items-center justify-center shrink-0 mt-0.5">
            <MessageSquareText className="w-4 h-4" />
          </span>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-sm font-bold text-[#263247]">
                Parent SMS Notifications
              </h2>
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                  enabled
                    ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                    : 'bg-[#F1F5FF] text-[#64748B]'
                }`}
              >
                {enabled ? 'Active' : 'Paused'}
              </span>
              {demoMode && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-200">
                  DEMO SMS MODE
                </span>
              )}
              {settings && (
                <span className="text-[11px] font-mono text-[#64748B]">
                  From:{' '}
                  <strong className="text-[#263247]">
                    {demoMode ? settings.demoSenderNumber : settings.senderId}
                  </strong>
                </span>
              )}
            </div>
            <p className="text-xs text-[#64748B] mt-0.5">
              Automatically notifies each student&apos;s registered parent/guardian mobile after
              Check-in and Check-out are saved.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={saving || loading}
            onClick={handleToggleEnabled}
            className={`h-8 px-3 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 ${
              enabled
                ? 'bg-[#55BFA5] hover:bg-[#44AD93] text-white'
                : 'border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[#263247]'
            }`}
          >
            {enabled ? 'Disable SMS' : 'Enable SMS'}
          </button>

          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247]"
          >
            {showConfig ? 'Hide Gateway Settings' : 'Gateway & DLT Settings'}
          </button>

          <button
            type="button"
            onClick={loadSmsData}
            title="Refresh SMS logs"
            className="h-8 w-8 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#5B8DEF]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Dedicated Demo SMS Mode Admin Control Bar */}
      <div
        className={`p-4 rounded-2xl border transition-colors ${
          demoMode
            ? 'bg-amber-50/75 border-amber-200/90'
            : 'bg-[#F8FAFF]/70 border-[#DCE5F5]'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                demoMode ? 'bg-amber-200/70 text-amber-900' : 'bg-[#5B8DEF]/12 text-[#5B8DEF]'
              }`}
            >
              <FlaskConical className="w-4 h-4" />
            </span>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-display text-xs font-bold text-[#263247]">
                  Demo SMS Mode (No DLT or Paid SMS API Needed)
                </h3>
                <span
                  className={`text-[10.5px] font-bold px-2 py-0.5 rounded-md ${
                    demoMode
                      ? 'bg-amber-200/80 text-amber-950'
                      : 'bg-slate-200/70 text-slate-700'
                  }`}
                >
                  {demoMode ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <p className="text-[11.5px] text-[#52627A] mt-0.5">
                {demoMode
                  ? 'Active: Student Check-in and Check-out generate simulated parent SMS messages using your configured demo Airtel number. Messages are saved in SMS history as DEMO ONLY and are not actually sent.'
                  : 'Enable Demo SMS Mode to test parent Check-in and Check-out SMS notifications locally without DLT registration or paid gateway API keys.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <form onSubmit={handleSaveDemoNumber} className="flex items-center gap-1.5">
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={demoSenderNumber}
                  onChange={(e) => setDemoSenderNumber(e.target.value)}
                  placeholder="+919810000000"
                  aria-label="Demo Airtel sender number"
                  className="h-8 w-40 pl-8 pr-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>
              <button
                type="submit"
                disabled={saving || loading}
                className="h-8 px-2.5 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[11px] font-semibold text-[#263247] disabled:opacity-50"
              >
                Save Demo Number
              </button>
            </form>

            <button
              type="button"
              disabled={saving || loading}
              onClick={handleToggleDemoMode}
              className={`h-8 px-3.5 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 ${
                demoMode
                  ? 'bg-amber-600 hover:bg-amber-700 text-white'
                  : 'bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white'
              }`}
            >
              {demoMode ? 'Disable Demo SMS Mode' : 'Enable Demo SMS Mode'}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {notice && (
        <div className="p-3 rounded-xl bg-[#55BFA5]/12 border border-[#55BFA5]/30 text-xs text-[#24725F]">
          {notice}
        </div>
      )}

      {/* Gateway & Indian TRAI/DLT Configuration Drawer (Preserved for Live Deployment) */}
      {showConfig && (
        <form
          onSubmit={handleSaveSettings}
          className="p-4 rounded-2xl border border-[#DCE5F5] bg-[#F8FAFF]/60 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-[#E5ECF8]">
            <div>
              <h3 className="font-display text-xs font-bold text-[#263247]">
                Live SMS Gateway &amp; TRAI / DLT Configuration
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Preserved for real carrier delivery when Demo SMS Mode is turned off. API keys
                remain strictly in backend environment variables.
              </p>
            </div>
            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                demoMode
                  ? 'bg-amber-100 text-amber-800'
                  : selectedProviderConfigured
                    ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                    : 'bg-[#F4CE62]/25 text-[#8A6709]'
              }`}
            >
              {demoMode ? (
                <>
                  <FlaskConical className="w-3.5 h-3.5" />
                  <span>Demo SMS Mode Overriding Live Dispatch</span>
                </>
              ) : selectedProviderConfigured ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Backend Credentials Ready</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Set {providerMeta.envVars} in Backend Env</span>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Live SMS Gateway Provider
              </label>
              <select
                value={gatewayProvider}
                onChange={(e) => setGatewayProvider(e.target.value as SmsGatewayProvider)}
                className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              >
                <option value="msg91">MSG91 (Indian DLT)</option>
                <option value="fast2sms">Fast2SMS (Indian DLT)</option>
                <option value="twilio">Twilio SMS</option>
                <option value="custom_dlt_webhook">Custom DLT HTTP Gateway</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Approved Sender ID / Number *
              </label>
              <input
                type="text"
                required
                value={senderId}
                onChange={(e) => setSenderId(e.target.value)}
                placeholder="e.g., DTPILT or +919800000000"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Default Country Code
              </label>
              <input
                type="text"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                placeholder="+91"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                TRAI DLT Principal Entity ID
              </label>
              <input
                type="text"
                value={dltEntityId}
                onChange={(e) => setDltEntityId(e.target.value)}
                placeholder="Optional 19-digit DLT PE ID"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Check-in DLT Template ID
              </label>
              <input
                type="text"
                value={dltCheckInTemplateId}
                onChange={(e) => setDltCheckInTemplateId(e.target.value)}
                placeholder="DLT Template ID for Check-in SMS"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Check-out DLT Template ID
              </label>
              <input
                type="text"
                value={dltCheckOutTemplateId}
                onChange={(e) => setDltCheckOutTemplateId(e.target.value)}
                placeholder="DLT Template ID for Check-out SMS"
                className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Check-in SMS Template (requires &#123;&#123;studentName&#125;&#125;, &#123;&#123;date&#125;&#125;, &#123;&#123;time&#125;&#125;)
              </label>
              <input
                type="text"
                required
                value={checkInMessageTemplate}
                onChange={(e) => setCheckInMessageTemplate(e.target.value)}
                className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                Check-out SMS Template (requires &#123;&#123;studentName&#125;&#125;, &#123;&#123;date&#125;&#125;, &#123;&#123;time&#125;&#125;)
              </label>
              <input
                type="text"
                required
                value={checkOutMessageTemplate}
                onChange={(e) => setCheckOutMessageTemplate(e.target.value)}
                className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-[#64748B]">{providerMeta.note}</span>
            <button
              type="submit"
              disabled={saving}
              className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 self-end sm:self-auto disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save SMS Settings'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Summary Stats Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Check-in SMS</div>
          <div className="font-mono text-base font-bold text-[#263247] tabular-nums mt-0.5">
            {summary.checkInCount}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Check-out SMS</div>
          <div className="font-mono text-base font-bold text-[#263247] tabular-nums mt-0.5">
            {summary.checkOutCount}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-amber-200/80 bg-amber-50/50">
          <div className="text-[11px] text-amber-800 font-medium">DEMO ONLY</div>
          <div className="font-mono text-base font-bold text-amber-700 tabular-nums mt-0.5">
            {summary.demoOnly}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Sent / Delivered</div>
          <div className="font-mono text-base font-bold text-[#379E85] tabular-nums mt-0.5">
            {summary.sent + summary.delivered}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Failed</div>
          <div className="font-mono text-base font-bold text-[#D64B4B] tabular-nums mt-0.5">
            {summary.failed}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Pending</div>
          <div className="font-mono text-base font-bold text-[#9F7A14] tabular-nums mt-0.5">
            {summary.pending}
          </div>
        </div>
      </div>

      {/* History Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
        <div className="flex items-center gap-1 text-xs">
          <button
            type="button"
            onClick={() => setEventFilter('all')}
            className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors ${
              eventFilter === 'all'
                ? 'bg-[#5B8DEF]/12 text-[#4373D6]'
                : 'text-[#64748B] hover:text-[#263247]'
            }`}
          >
            All History
          </button>
          <button
            type="button"
            onClick={() => setEventFilter('check_in')}
            className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors ${
              eventFilter === 'check_in'
                ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                : 'text-[#64748B] hover:text-[#263247]'
            }`}
          >
            Check-in SMS
          </button>
          <button
            type="button"
            onClick={() => setEventFilter('check_out')}
            className={`px-2.5 py-1.5 rounded-xl font-medium transition-colors ${
              eventFilter === 'check_out'
                ? 'bg-[#A78BFA]/15 text-[#6D4CD9]'
                : 'text-[#64748B] hover:text-[#263247]'
            }`}
          >
            Check-out SMS
          </button>
        </div>

        <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | SmsDeliveryStatus)}
            aria-label="Filter SMS delivery status"
            className="h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
          >
            <option value="all">All Statuses</option>
            <option value="demo_only">DEMO ONLY</option>
            <option value="sent">Sent</option>
            <option value="delivered">Delivered</option>
            <option value="failed">Failed</option>
            <option value="pending">Pending</option>
          </select>

          <div className="relative w-48 sm:w-56">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Student or parent phone..."
              className="w-full h-8 pl-8 pr-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
            />
          </div>
        </div>
      </div>

      {/* SMS History Table */}
      {notifications.length === 0 ? (
        <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
          No parent SMS notifications recorded for the selected filters yet.
        </div>
      ) : (
        <div className="border border-[#E5ECF8] rounded-2xl overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
              <tr>
                <th className="text-left font-semibold px-3 py-2.5">Student</th>
                <th className="text-left font-semibold px-3 py-2.5">Parent Mobile</th>
                <th className="text-left font-semibold px-3 py-2.5">Event</th>
                <th className="text-left font-semibold px-3 py-2.5">Date &amp; Time</th>
                <th className="text-left font-semibold px-3 py-2.5">Sender</th>
                <th className="text-left font-semibold px-3 py-2.5">Message</th>
                <th className="text-left font-semibold px-3 py-2.5">Status</th>
                <th className="text-right font-semibold px-3 py-2.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5FF] bg-white">
              {notifications.map((n) => (
                <tr key={n.id} className="hover:bg-[#F8FAFF]/60 align-top">
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="font-semibold text-[#263247]">{n.studentName}</div>
                    <div className="text-[11px] font-mono text-[#64748B]">
                      Roll {n.rollNumber}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[#263247] whitespace-nowrap">
                    {n.recipientPhone || '—'}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                        n.eventType === 'check_in'
                          ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                          : 'bg-[#A78BFA]/15 text-[#6D4CD9]'
                      }`}
                    >
                      {n.eventType === 'check_in' ? 'Check-in' : 'Check-out'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[#64748B] whitespace-nowrap">
                    <div>{n.attendanceDate}</div>
                    <div className="text-[11px]">
                      {new Date(n.eventTimestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="font-mono text-[#263247]">{n.senderIdentity}</div>
                    {n.gatewayProvider === 'demo_airtel' && (
                      <div className="text-[10.5px] text-amber-700 font-medium">
                        Demo Airtel
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 min-w-[240px] max-w-[360px]">
                    <p className="text-[11.5px] text-[#263247] leading-relaxed whitespace-normal break-words">
                      {n.messageBody || '—'}
                    </p>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    {n.status === 'demo_only' ? (
                      <div>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-200 text-[10.5px] font-bold">
                          <FlaskConical className="w-3 h-3 shrink-0" />
                          <span>DEMO ONLY</span>
                        </span>
                        <div className="text-[10.5px] text-amber-700 mt-0.5">
                          Not actually sent
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        {n.status === 'delivered' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#379E85] shrink-0" />
                        ) : n.status === 'sent' ? (
                          <Send className="w-3.5 h-3.5 text-[#5B8DEF] shrink-0" />
                        ) : n.status === 'failed' ? (
                          <XCircle className="w-3.5 h-3.5 text-[#D64B4B] shrink-0" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 text-[#9F7A14] shrink-0" />
                        )}
                        <span
                          className={`font-semibold capitalize ${
                            n.status === 'delivered'
                              ? 'text-[#379E85]'
                              : n.status === 'sent'
                                ? 'text-[#4373D6]'
                                : n.status === 'failed'
                                  ? 'text-[#D64B4B]'
                                  : 'text-[#9F7A14]'
                          }`}
                        >
                          {n.status}
                        </span>
                      </div>
                    )}
                    {n.status === 'failed' && n.errorMessage && (
                      <div
                        className="text-[10.5px] text-[#D64B4B] mt-0.5 max-w-[220px] truncate"
                        title={n.errorMessage}
                      >
                        {n.errorMessage}
                      </div>
                    )}
                    {n.attemptCount > 1 && (
                      <div className="text-[10.5px] text-[#64748B] font-mono">
                        Attempts: {n.attemptCount}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    {n.status === 'failed' ? (
                      <button
                        type="button"
                        disabled={retryingId === n.id}
                        onClick={() => handleRetry(n.id)}
                        className="h-7 px-2.5 rounded-lg border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-[11px] font-semibold text-[#5B8DEF] inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{retryingId === n.id ? 'Retrying...' : 'Retry'}</span>
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#94A3B8]">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
