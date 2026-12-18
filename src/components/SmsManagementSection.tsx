import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileEdit,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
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
  android_sim: {
    label: 'Personal SIM (Android Gateway)',
    envVars: 'Gateway Key in Admin Settings',
    note: 'Uses an authorized Android phone SIM card to dispatch attendance SMS without DLT or MSG91 credentials.',
  },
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

const RAW_EVENT_IDENTIFIERS = new Set([
  'check_in',
  'check_out',
  'checkin',
  'checkout',
  'check-in',
  'check-out',
  'test',
]);

function isRawEventIdentifier(value: string): boolean {
  return RAW_EVENT_IDENTIFIERS.has(value.trim().toLowerCase());
}

function replacePreviewPlaceholder(template: string, name: string, value: string): string {
  const pattern = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}|\\{\\s*${name}\\s*\\}`, 'gi');
  return template.replace(pattern, () => value);
}

function renderPreviewText(template: string, sampleTime: string): string {
  const sampleDate = new Date().toISOString().slice(0, 10);
  const classVal = /\bclass\s+\{\{?\s*class\s*\}?\}/i.test(template) ? '10 - A' : 'Class 10 - A';
  let output = template;
  output = replacePreviewPlaceholder(output, 'student_name', 'Aarav Sharma');
  output = replacePreviewPlaceholder(output, 'studentName', 'Aarav Sharma');
  output = replacePreviewPlaceholder(output, 'class', classVal);
  output = replacePreviewPlaceholder(output, 'className', 'Class 10');
  output = replacePreviewPlaceholder(output, 'section', 'A');
  output = replacePreviewPlaceholder(output, 'division', 'A');
  output = replacePreviewPlaceholder(output, 'roll_number', '12');
  output = replacePreviewPlaceholder(output, 'rollNumber', '12');
  output = replacePreviewPlaceholder(output, 'time', sampleTime);
  output = replacePreviewPlaceholder(output, 'date', sampleDate);
  output = replacePreviewPlaceholder(output, 'senderId', 'School');
  return output.trim();
}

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
    failed: 0,
    pending: 0,
    sending: 0,
  });

  const [eventFilter, setEventFilter] = useState<'all' | SmsEventType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | SmsDeliveryStatus>('all');
  const [search, setSearch] = useState('');
  const [showConfig, setShowConfig] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingTemplates, setSavingTemplates] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editable form state
  const [enabled, setEnabled] = useState(false);
  const [gatewayProvider, setGatewayProvider] = useState<SmsGatewayProvider>('android_sim');
  const [senderId, setSenderId] = useState('Personal SIM');
  const [countryCode, setCountryCode] = useState('+91');
  const [dltEntityId, setDltEntityId] = useState('');
  const [dltCheckInTemplateId, setDltCheckInTemplateId] = useState('');
  const [dltCheckOutTemplateId, setDltCheckOutTemplateId] = useState('');
  const [checkInMessageTemplate, setCheckInMessageTemplate] = useState('');
  const [checkOutMessageTemplate, setCheckOutMessageTemplate] = useState('');

  const checkInTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const checkOutTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const hydrateForm = useCallback((s: SmsSettings) => {
    setEnabled(s.enabled);
    setGatewayProvider(s.gatewayProvider || 'android_sim');
    setSenderId(s.senderId);
    setCountryCode(s.countryCode || '+91');
    setDltEntityId(s.dltEntityId || '');
    setDltCheckInTemplateId(s.dltCheckInTemplateId || '');
    setDltCheckOutTemplateId(s.dltCheckOutTemplateId || '');
    setCheckInMessageTemplate(s.checkInMessageTemplate);
    setCheckOutMessageTemplate(s.checkOutMessageTemplate);
  }, []);

  const loadSmsSettings = useCallback(async () => {
    const settingsRes = await apiRequest<{
      settings: SmsSettings;
      providerCredentialsConfigured: SmsProviderEnvStatus;
    }>('/api/sms/settings');
    setSettings(settingsRes.settings);
    setEnvStatus(settingsRes.providerCredentialsConfigured);
    hydrateForm(settingsRes.settings);
  }, [hydrateForm]);

  const loadSmsNotifications = useCallback(async () => {
    const params = new URLSearchParams({
      eventType: eventFilter,
      status: statusFilter,
      ...(search.trim() ? { search: search.trim() } : {}),
    });
    const listRes = await apiRequest<{
      summary: SmsNotificationsSummary;
      notifications: SmsNotificationItem[];
    }>(`/api/sms/notifications?${params.toString()}`);
    setSummary(listRes.summary);
    setNotifications(listRes.notifications);
  }, [eventFilter, statusFilter, search]);

  const loadSmsData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([loadSmsSettings(), loadSmsNotifications()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load SMS management data');
    } finally {
      setLoading(false);
    }
  }, [loadSmsSettings, loadSmsNotifications]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    loadSmsSettings()
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Failed to load SMS settings');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loadSmsSettings]);

  useEffect(() => {
    let active = true;
    loadSmsNotifications().catch((err: unknown) => {
      if (active) {
        setError(err instanceof Error ? err.message : 'Failed to load SMS notification history');
      }
    });
    return () => {
      active = false;
    };
  }, [loadSmsNotifications]);

  const insertPlaceholder = (
    target: 'check_in' | 'check_out',
    placeholder: '{student_name}' | '{class}' | '{time}' | '{date}'
  ) => {
    const ref = target === 'check_in' ? checkInTextareaRef.current : checkOutTextareaRef.current;
    const current = target === 'check_in' ? checkInMessageTemplate : checkOutMessageTemplate;
    const setter = target === 'check_in' ? setCheckInMessageTemplate : setCheckOutMessageTemplate;

    if (!ref) {
      setter(`${current}${placeholder}`);
      return;
    }

    const start = ref.selectionStart ?? current.length;
    const end = ref.selectionEnd ?? current.length;
    const nextValue = current.slice(0, start) + placeholder + current.slice(end);
    setter(nextValue);

    requestAnimationFrame(() => {
      ref.focus();
      const cursor = start + placeholder.length;
      ref.setSelectionRange(cursor, cursor);
    });
  };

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
      setEnabled(res.settings.enabled);
      setNotice(
        res.settings.enabled
          ? 'Automatic Check-in and Check-out SMS notifications enabled.'
          : 'Automatic SMS notifications paused.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update SMS toggle');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTemplates = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCheckIn = checkInMessageTemplate.trim();
    const trimmedCheckOut = checkOutMessageTemplate.trim();
    if (!trimmedCheckIn || !trimmedCheckOut) {
      setError('Both Check-in and Check-out SMS message templates are required.');
      return;
    }
    if (isRawEventIdentifier(trimmedCheckIn) || isRawEventIdentifier(trimmedCheckOut)) {
      setError(
        'Message templates must contain full message text, not a raw event name like "check_in" or "check_out".'
      );
      return;
    }
    setSavingTemplates(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        settings: SmsSettings;
        providerCredentialsConfigured: SmsProviderEnvStatus;
      }>('/api/sms/settings', {
        method: 'PUT',
        body: JSON.stringify({
          checkInMessageTemplate: trimmedCheckIn,
          checkOutMessageTemplate: trimmedCheckOut,
        }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      setCheckInMessageTemplate(res.settings.checkInMessageTemplate);
      setCheckOutMessageTemplate(res.settings.checkOutMessageTemplate);
      setNotice(
        'Custom Check-in and Check-out SMS templates saved with dynamic student, class, date, and time fields.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save custom SMS templates');
    } finally {
      setSavingTemplates(false);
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
          gatewayProvider,
          senderId,
          countryCode,
          ...(gatewayProvider !== 'android_sim'
            ? {
                dltEntityId,
                dltCheckInTemplateId,
                dltCheckOutTemplateId,
              }
            : {}),
          checkInMessageTemplate,
          checkOutMessageTemplate,
        }),
      });
      setSettings(res.settings);
      setEnvStatus(res.providerCredentialsConfigured);
      hydrateForm(res.settings);
      setNotice('SMS gateway settings saved successfully.');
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
      await loadSmsNotifications();
      if (res.notification.status === 'failed') {
        setError(`Retry failed: ${res.notification.errorMessage || 'Gateway error'}`);
      } else if (res.notification.status === 'pending') {
        setNotice(
          `SMS notification #${notificationId} moved back to Pending queue for Android SIM delivery.`
        );
      } else {
        setNotice(`SMS notification #${notificationId} ${res.notification.status} successfully.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to retry SMS notification');
    } finally {
      setRetryingId(null);
    }
  };

  const isAndroidSim = gatewayProvider === 'android_sim';
  const androidLive = settings?.androidGatewayStatus;
  const selectedProviderConfigured = isAndroidSim
    ? Boolean(androidLive?.online || androidLive?.tokenConfigured || androidLive?.endpointConfigured)
    : envStatus
      ? envStatus[gatewayProvider]
      : false;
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
                Attendance SMS Notifications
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
              {settings && (
                <span className="text-[11px] font-mono text-[#64748B]">
                  From:{' '}
                  <strong className="text-[#263247]">
                    {isAndroidSim ? 'Personal SIM' : settings.senderId}
                  </strong>
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md ${
                  isAndroidSim
                    ? androidLive?.online
                      ? 'bg-[#55BFA5]/12 text-[#2E856F]'
                      : androidLive?.tokenConfigured || androidLive?.endpointConfigured
                        ? 'bg-[#5B8DEF]/12 text-[#4373D6]'
                        : 'bg-[#F4CE62]/25 text-[#8A6709]'
                    : selectedProviderConfigured
                      ? 'bg-[#55BFA5]/12 text-[#2E856F]'
                      : 'bg-[#F4CE62]/25 text-[#8A6709]'
                }`}
              >
                {isAndroidSim ? (
                  <>
                    <Smartphone className="w-3 h-3" />
                    <span>{androidLive?.label || 'Pair Phone in Settings'}</span>
                  </>
                ) : selectedProviderConfigured ? (
                  <>
                    <ShieldCheck className="w-3 h-3" />
                    <span>{gatewayProvider.toUpperCase()} Ready</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3 h-3" />
                    <span>Set {providerMeta.envVars}</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs text-[#64748B] mt-0.5">
              Automatically dispatches Check-in and Check-out SMS to each student&apos;s registered
              parent/guardian mobile (and optionally Admin mobile) via your Personal SIM Gateway or
              configured SMS provider.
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
            {showConfig ? 'Hide Gateway Config' : 'Gateway Config'}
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

      {/* Custom SMS Message Template Editor */}
      <form
        onSubmit={handleSaveTemplates}
        className="p-4 rounded-2xl border border-[#DCE5F5] bg-[#F8FAFF]/50 space-y-3.5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-[#E5ECF8]">
          <div className="flex items-start gap-2">
            <FileEdit className="w-4 h-4 text-[#5B8DEF] shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-xs font-bold text-[#263247]">
                Check-in &amp; Check-out SMS Message Templates
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Supports{' '}
                <code className="font-mono text-[#4373D6] bg-[#5B8DEF]/10 px-1 py-0.5 rounded">
                  {'{student_name}'}
                </code>
                ,{' '}
                <code className="font-mono text-[#4373D6] bg-[#5B8DEF]/10 px-1 py-0.5 rounded">
                  {'{class}'}
                </code>
                ,{' '}
                <code className="font-mono text-[#4373D6] bg-[#5B8DEF]/10 px-1 py-0.5 rounded">
                  {'{time}'}
                </code>
                , and{' '}
                <code className="font-mono text-[#4373D6] bg-[#5B8DEF]/10 px-1 py-0.5 rounded">
                  {'{date}'}
                </code>{' '}
                placeholders.
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={savingTemplates || loading}
            className="h-8 px-3.5 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingTemplates ? 'Saving Templates...' : 'Save Message Templates'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Check-in Custom Message */}
          <div className="p-3.5 rounded-xl border border-[#E5ECF8] bg-white space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="checkin-sms-template"
                className="text-xs font-semibold text-[#2E856F]"
              >
                Check-in SMS Message
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {(['{student_name}', '{class}', '{time}', '{date}'] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertPlaceholder('check_in', tag)}
                    className="px-1.5 py-0.5 rounded-md border border-[#DCE5F5] bg-[#F8FAFF] hover:bg-[#EEF3FE] text-[10px] font-mono text-[#4373D6]"
                  >
                    +{tag}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              id="checkin-sms-template"
              ref={checkInTextareaRef}
              rows={3}
              required
              maxLength={1000}
              value={checkInMessageTemplate}
              onChange={(e) => setCheckInMessageTemplate(e.target.value)}
              placeholder="Dear Parent, your child {student_name} of Class {class} has checked in at {time} on {date}. - School Administration"
              className="w-full p-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF] leading-relaxed"
            />

            <div className="p-2.5 rounded-xl bg-[#F8FAFF] border border-[#EDF2FC]">
              <div className="text-[10.5px] font-semibold text-[#64748B] mb-0.5">
                Live Check-in Preview
              </div>
              <p className="text-[11.5px] text-[#263247] whitespace-pre-wrap break-words leading-relaxed">
                {renderPreviewText(checkInMessageTemplate, '09:05:12 am') || '—'}
              </p>
            </div>
          </div>

          {/* Check-out Custom Message */}
          <div className="p-3.5 rounded-xl border border-[#E5ECF8] bg-white space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="checkout-sms-template"
                className="text-xs font-semibold text-[#6D4CD9]"
              >
                Check-out SMS Message
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {(['{student_name}', '{class}', '{time}', '{date}'] as const).map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertPlaceholder('check_out', tag)}
                    className="px-1.5 py-0.5 rounded-md border border-[#DCE5F5] bg-[#F8FAFF] hover:bg-[#EEF3FE] text-[10px] font-mono text-[#4373D6]"
                  >
                    +{tag}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              id="checkout-sms-template"
              ref={checkOutTextareaRef}
              rows={3}
              required
              maxLength={1000}
              value={checkOutMessageTemplate}
              onChange={(e) => setCheckOutMessageTemplate(e.target.value)}
              placeholder="Dear Parent, your child {student_name} of Class {class} has checked out at {time} on {date}. - School Administration"
              className="w-full p-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF] leading-relaxed"
            />

            <div className="p-2.5 rounded-xl bg-[#F8FAFF] border border-[#EDF2FC]">
              <div className="text-[10.5px] font-semibold text-[#64748B] mb-0.5">
                Live Check-out Preview
              </div>
              <p className="text-[11.5px] text-[#263247] whitespace-pre-wrap break-words leading-relaxed">
                {renderPreviewText(checkOutMessageTemplate, '02:15:40 pm') || '—'}
              </p>
            </div>
          </div>
        </div>
      </form>

      {/* Gateway Configuration Drawer */}
      {showConfig && (
        <form
          onSubmit={handleSaveSettings}
          className="p-4 rounded-2xl border border-[#DCE5F5] bg-[#F8FAFF]/60 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-[#E5ECF8]">
            <div>
              <h3 className="font-display text-xs font-bold text-[#263247]">
                SMS Gateway Provider Configuration
              </h3>
              <p className="text-[11px] text-[#64748B]">
                Use your Personal Android SIM Gateway directly without DLT/MSG91, or switch to an
                aggregator provider with server environment credentials.
              </p>
            </div>
            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                selectedProviderConfigured
                  ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                  : 'bg-[#F4CE62]/25 text-[#8A6709]'
              }`}
            >
              {selectedProviderConfigured ? (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{isAndroidSim ? androidLive?.label || 'SIM Gateway Paired' : 'Backend Credentials Ready'}</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{isAndroidSim ? 'Pair Android Phone in Settings' : `Set ${providerMeta.envVars}`}</span>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                SMS Gateway Mode
              </label>
              <select
                value={gatewayProvider}
                onChange={(e) => setGatewayProvider(e.target.value as SmsGatewayProvider)}
                className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              >
                <option value="android_sim">Personal SIM (Android Gateway)</option>
                <option value="msg91">MSG91 (Indian DLT)</option>
                <option value="fast2sms">Fast2SMS (Indian DLT)</option>
                <option value="twilio">Twilio SMS</option>
                <option value="custom_dlt_webhook">Custom DLT HTTP Gateway</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[#263247] mb-1">
                {isAndroidSim ? 'SIM Sender Label' : 'Approved Sender ID / Number *'}
              </label>
              <input
                type="text"
                required={!isAndroidSim}
                value={senderId}
                onChange={(e) => setSenderId(e.target.value)}
                placeholder={isAndroidSim ? 'Personal SIM' : 'e.g., DTPILT or +919800000000'}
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
          </div>

          {!isAndroidSim && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-[#64748B]">{providerMeta.note}</span>
            <button
              type="submit"
              disabled={saving}
              className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 self-end sm:self-auto disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Gateway Settings'}</span>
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
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Sent / Delivered</div>
          <div className="font-mono text-base font-bold text-[#379E85] tabular-nums mt-0.5">
            {summary.sent + summary.delivered}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Sending</div>
          <div className="font-mono text-base font-bold text-[#4373D6] tabular-nums mt-0.5">
            {summary.sending}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Pending</div>
          <div className="font-mono text-base font-bold text-[#9F7A14] tabular-nums mt-0.5">
            {summary.pending}
          </div>
        </div>
        <div className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60">
          <div className="text-[11px] text-[#64748B]">Failed</div>
          <div className="font-mono text-base font-bold text-[#D64B4B] tabular-nums mt-0.5">
            {summary.failed}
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
            <option value="pending">Pending</option>
            <option value="sending">Sending</option>
            <option value="sent">Sent</option>
            <option value="delivered">Delivered</option>
            <option value="failed">Failed</option>
          </select>

          <div className="relative w-48 sm:w-56">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Student or mobile..."
              className="w-full h-8 pl-8 pr-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
            />
          </div>
        </div>
      </div>

      {/* SMS History Table */}
      {notifications.length === 0 ? (
        <div className="py-8 text-center rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] text-xs text-[#64748B]">
          No SMS notifications recorded for the selected filters yet.
        </div>
      ) : (
        <div className="border border-[#E5ECF8] rounded-2xl overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
              <tr>
                <th className="text-left font-semibold px-3 py-2.5">Student</th>
                <th className="text-left font-semibold px-3 py-2.5">Recipient Mobile</th>
                <th className="text-left font-semibold px-3 py-2.5">Type</th>
                <th className="text-left font-semibold px-3 py-2.5">Date &amp; Time</th>
                <th className="text-left font-semibold px-3 py-2.5">Gateway</th>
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
                      {n.rollNumber === 'TEST' ? 'Admin Test' : `Roll ${n.rollNumber}`}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="font-mono text-[#263247]">{n.recipientPhone || '—'}</div>
                    <div className="text-[10.5px] font-medium text-[#64748B] capitalize">
                      {n.recipientType === 'admin' ? 'Admin Mobile' : 'Parent Mobile'}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${
                        n.eventType === 'check_in'
                          ? 'bg-[#55BFA5]/15 text-[#2E856F]'
                          : n.eventType === 'check_out'
                            ? 'bg-[#A78BFA]/15 text-[#6D4CD9]'
                            : 'bg-[#5B8DEF]/15 text-[#4373D6]'
                      }`}
                    >
                      {n.eventType === 'check_in'
                        ? 'Check-in'
                        : n.eventType === 'check_out'
                          ? 'Check-out'
                          : 'Test'}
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
                    <div className="text-[10.5px] text-[#64748B] uppercase">
                      {n.gatewayProvider === 'android_sim' ? 'Personal SIM' : n.gatewayProvider}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 min-w-[240px] max-w-[360px]">
                    <p className="text-[11.5px] text-[#263247] leading-relaxed whitespace-pre-wrap break-words">
                      {n.messageBody || '—'}
                    </p>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      {n.status === 'delivered' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#379E85] shrink-0" />
                      ) : n.status === 'sent' ? (
                        <Send className="w-3.5 h-3.5 text-[#5B8DEF] shrink-0" />
                      ) : n.status === 'sending' ? (
                        <RefreshCw className="w-3.5 h-3.5 text-[#4373D6] animate-spin shrink-0" />
                      ) : n.status === 'failed' ? (
                        <XCircle className="w-3.5 h-3.5 text-[#D64B4B] shrink-0" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-[#9F7A14] shrink-0" />
                      )}
                      <span
                        className={`font-semibold capitalize ${
                          n.status === 'delivered'
                            ? 'text-[#379E85]'
                            : n.status === 'sent' || n.status === 'sending'
                              ? 'text-[#4373D6]'
                              : n.status === 'failed'
                                ? 'text-[#D64B4B]'
                                : 'text-[#9F7A14]'
                        }`}
                      >
                        {n.status}
                      </span>
                    </div>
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
