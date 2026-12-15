import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, FileSpreadsheet, RefreshCw, Unplug } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { getGoogleAccessToken, signInWithGoogle } from '../lib/firebase.ts';
import type { ClassItem } from '../types.ts';

interface GoogleSheetsViewProps {
  classes: ClassItem[];
  onSynced: () => void;
}

interface SheetsStatusResponse {
  connection: {
    id: number;
    googleEmail: string;
    status: string;
    connectedAt: string;
  } | null;
  spreadsheets: Array<{
    id: number;
    spreadsheetId: string;
    spreadsheetName: string;
    worksheetName: string;
    lastSyncedAt: string | null;
    status: string;
  }>;
  syncHistory: Array<{
    id: number;
    rowsSynced: number;
    duplicateCount: number;
    errorCount: number;
    status: string;
    errorLog: string;
    createdAt: string;
  }>;
}

export const GoogleSheetsView: React.FC<GoogleSheetsViewProps> = ({ classes, onSynced }) => {
  const [statusData, setStatusData] = useState<SheetsStatusResponse | null>(null);
  const [hasActiveToken, setHasActiveToken] = useState<boolean>(Boolean(getGoogleAccessToken()));
  const [files, setFiles] = useState<Array<{ id: string; name: string; modifiedTime?: string }>>([]);
  const [selectedFileId, setSelectedFileId] = useState('');
  const [selectedFileName, setSelectedFileName] = useState('');
  const [worksheets, setWorksheets] = useState<string[]>([]);
  const [selectedWorksheet, setSelectedWorksheet] = useState('');

  const [headers, setHeaders] = useState<string[]>([]);
  const [previewRows, setPreviewRows] = useState<string[][]>([]);
  const [existingRolls, setExistingRolls] = useState<
    Array<{ rollNumber: string; className: string; divisionName: string }>
  >([]);

  const [mapping, setMapping] = useState({
    fullName: '',
    rollNumber: '',
    className: '',
    divisionName: '',
    email: '',
    phone: '',
  });

  const [defaultClassId, setDefaultClassId] = useState<number>(classes[0]?.id || 0);
  const selectedCls = classes.find((c) => c.id === defaultClassId) || classes[0];
  const [defaultDivisionId, setDefaultDivisionId] = useState<number>(
    selectedCls?.divisions[0]?.id || 0
  );

  const [syncResult, setSyncResult] = useState<{
    importedCount: number;
    duplicateCount: number;
    errorCount: number;
    errors: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiRequest<SheetsStatusResponse>('/api/sheets/status');
      setStatusData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Google Sheets status');
    }
  }, []);

  const loadFiles = useCallback(async () => {
    if (!getGoogleAccessToken()) {
      setHasActiveToken(false);
      return;
    }
    setHasActiveToken(true);
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{ files: Array<{ id: string; name: string; modifiedTime?: string }> }>(
        '/api/sheets/spreadsheets',
        { includeGoogleToken: true }
      );
      setFiles(res.files);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to fetch Google Drive spreadsheets');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    if (getGoogleAccessToken()) {
      loadFiles();
    }
  }, [loadStatus, loadFiles]);

  const handleConnectGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
      await apiRequest('/api/sheets/connect', {
        method: 'POST',
        includeGoogleToken: true,
      });
      setHasActiveToken(true);
      await loadStatus();
      await loadFiles();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Google account connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    await apiRequest('/api/sheets/disconnect', { method: 'POST' });
    setFiles([]);
    setWorksheets([]);
    setHeaders([]);
    setPreviewRows([]);
    await loadStatus();
  };

  const handleSelectSpreadsheet = async (fileId: string) => {
    const file = files.find((f) => f.id === fileId);
    setSelectedFileId(fileId);
    setSelectedFileName(file?.name || '');
    setWorksheets([]);
    setSelectedWorksheet('');
    setHeaders([]);
    setPreviewRows([]);
    if (!fileId) return;

    setBusy(true);
    setError(null);
    try {
      const meta = await apiRequest<{ title: string; worksheets: string[] }>(
        `/api/sheets/spreadsheets/${encodeURIComponent(fileId)}/meta`,
        { includeGoogleToken: true }
      );
      setWorksheets(meta.worksheets);
      if (meta.worksheets[0]) {
        await handleLoadPreview(fileId, meta.worksheets[0]);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load worksheets');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadPreview = async (fileId: string, wsName: string) => {
    setSelectedWorksheet(wsName);
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        headers: string[];
        rows: string[][];
        existingRollNumbers: Array<{ rollNumber: string; className: string; divisionName: string }>;
      }>(`/api/sheets/spreadsheets/${encodeURIComponent(fileId)}/preview`, {
        method: 'POST',
        includeGoogleToken: true,
        body: JSON.stringify({ worksheetName: wsName }),
      });
      setHeaders(res.headers);
      setPreviewRows(res.rows);
      setExistingRolls(res.existingRollNumbers);

      const autoGuess = (keywords: string[]) =>
        res.headers.find((h) => keywords.some((k) => h.toLowerCase().includes(k))) || '';
      setMapping({
        fullName: autoGuess(['student name', 'full name', 'name']),
        rollNumber: autoGuess(['roll', 'roll no', 'roll number']),
        className: autoGuess(['class', 'grade']),
        divisionName: autoGuess(['division', 'div', 'section']),
        email: autoGuess(['email']),
        phone: autoGuess(['phone', 'mobile', 'contact']),
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to preview worksheet rows');
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    if (!selectedFileId || !selectedWorksheet || !mapping.fullName || !mapping.rollNumber) {
      setError('Select a spreadsheet, worksheet, and map Student Name & Roll Number columns.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        importedCount: number;
        duplicateCount: number;
        errorCount: number;
        errors: string[];
      }>('/api/sheets/sync', {
        method: 'POST',
        includeGoogleToken: true,
        body: JSON.stringify({
          spreadsheetId: selectedFileId,
          spreadsheetName: selectedFileName,
          worksheetName: selectedWorksheet,
          columnMapping: mapping,
          defaultClassId,
          defaultDivisionId,
        }),
      });
      setSyncResult(res);
      await loadStatus();
      if (res.importedCount > 0) onSynced();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setBusy(false);
    }
  };

  const existingRollSet = new Set(existingRolls.map((r) => r.rollNumber));
  const rollColIdx = mapping.rollNumber ? headers.indexOf(mapping.rollNumber) : -1;
  const nameColIdx = mapping.fullName ? headers.indexOf(mapping.fullName) : -1;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">Google Sheets</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Connect your Google account via OAuth, map worksheet columns, detect duplicates, and sync student rosters.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {statusData?.connection && hasActiveToken ? (
            <>
              <button
                type="button"
                onClick={loadFiles}
                disabled={busy}
                className="h-9 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#5B8DEF]" />
                <span>Refresh Sheets</span>
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="h-9 px-3 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Unplug className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleConnectGoogle}
              disabled={busy}
              className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50 shadow-xs"
            >
              {busy ? 'Connecting...' : 'Connect Google Account'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Connection Status & Guide */}
      <div className="dp-card p-4 sm:p-5">
        {statusData?.connection && hasActiveToken ? (
          <div className="flex items-center gap-2.5 text-xs text-[#236B59]">
            <CheckCircle2 className="w-4 h-4 text-[#55BFA5] shrink-0" />
            <span>
              Connected to Google as <strong>{statusData.connection.googleEmail}</strong>. Select a
              spreadsheet below to map and sync students.
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="text-xs font-bold text-[#263247]">Google OAuth Session Required</div>
            <p className="text-xs text-[#64748B]">
              Click <strong>Connect Google Account</strong> above to grant read access to your
              Google Drive spreadsheets and worksheets. No Google tokens are stored in browser
              localStorage; access tokens remain strictly in memory for your active session.
            </p>
            <div className="text-[11px] text-[#94A3B8] pt-1">
              Ensure your Google Cloud OAuth consent screen allows Drive Readonly &amp; Google Sheets
              API scopes and this app URL is allowlisted in Firebase Auth Authorized Domains.
            </div>
          </div>
        )}
      </div>

      {/* Spreadsheet & Column Mapping */}
      {hasActiveToken && (
        <div className="dp-card p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                1. Select Google Spreadsheet
              </label>
              <select
                value={selectedFileId}
                onChange={(e) => handleSelectSpreadsheet(e.target.value)}
                className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white"
              >
                <option value="">Choose a spreadsheet ({files.length} available)</option>
                {files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                2. Select Worksheet Tab
              </label>
              <select
                value={selectedWorksheet}
                onChange={(e) => handleLoadPreview(selectedFileId, e.target.value)}
                disabled={worksheets.length === 0}
                className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white disabled:bg-[#F8FAFF]"
              >
                <option value="">Choose a worksheet</option>
                {worksheets.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {headers.length > 0 && (
            <>
              <div className="pt-2 border-t border-[#EDF2FC]">
                <div className="text-xs font-bold text-[#263247] mb-2.5">
                  3. Map Spreadsheet Columns to Student Fields
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  {(
                    [
                      ['fullName', 'Student Name *'],
                      ['rollNumber', 'Roll Number *'],
                      ['className', 'Class'],
                      ['divisionName', 'Division'],
                      ['email', 'Email'],
                      ['phone', 'Phone'],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key}>
                      <label className="block text-[11px] text-[#64748B] mb-1">{label}</label>
                      <select
                        value={mapping[key]}
                        onChange={(e) => setMapping({ ...mapping, [key]: e.target.value })}
                        className="w-full h-8 px-2 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                      >
                        <option value="">— Not mapped —</option>
                        {headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#EDF2FC]">
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">
                    Fallback Class (if Class column unmapped)
                  </label>
                  <select
                    value={defaultClassId}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setDefaultClassId(id);
                      const cls = classes.find((c) => c.id === id);
                      if (cls?.divisions[0]) setDefaultDivisionId(cls.divisions[0].id);
                    }}
                    className="w-full h-8 px-2 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                  >
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-[#64748B] mb-1">
                    Fallback Division
                  </label>
                  <select
                    value={defaultDivisionId}
                    onChange={(e) => setDefaultDivisionId(Number(e.target.value))}
                    className="w-full h-8 px-2 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                  >
                    {(selectedCls?.divisions || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        Division {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Preview Table */}
              <div>
                <div className="text-xs font-semibold text-[#263247] mb-1.5">
                  Preview ({previewRows.length} rows detected)
                </div>
                <div className="border border-[#E5ECF8] rounded-xl max-h-48 overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                      <tr>
                        <th className="text-left px-3 py-1.5 font-semibold">Name</th>
                        <th className="text-left px-3 py-1.5 font-semibold">Roll</th>
                        <th className="text-left px-3 py-1.5 font-semibold">Validation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5FF]">
                      {previewRows.slice(0, 12).map((row, idx) => {
                        const nm = nameColIdx !== -1 ? row[nameColIdx] || '' : '';
                        const rl = rollColIdx !== -1 ? row[rollColIdx] || '' : '';
                        const isDup = rl && existingRollSet.has(rl);
                        const isMissing = !nm || !rl;
                        return (
                          <tr key={idx}>
                            <td className="px-3 py-1.5">{nm || '—'}</td>
                            <td className="px-3 py-1.5 font-mono">{rl || '—'}</td>
                            <td className="px-3 py-1.5">
                              {isMissing ? (
                                <span className="text-[#D64B4B] font-medium">
                                  Missing required field
                                </span>
                              ) : isDup ? (
                                <span className="text-[#9F7A14] font-medium">
                                  Duplicate roll (will skip)
                                </span>
                              ) : (
                                <span className="text-[#379E85] font-medium">Ready</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleSync}
                  className="h-9 px-4 rounded-xl bg-[#55BFA5] hover:bg-[#44AD93] text-white text-xs font-semibold disabled:opacity-50 shadow-xs"
                >
                  {busy ? 'Synchronizing...' : 'Synchronize Students Now'}
                </button>
              </div>
            </>
          )}

          {syncResult && (
            <div className="p-3 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/10 text-xs text-[#263247]">
              <strong>Sync Complete:</strong> {syncResult.importedCount} imported ·{' '}
              {syncResult.duplicateCount} duplicate(s) skipped · {syncResult.errorCount} error(s).
            </div>
          )}
        </div>
      )}

      {/* Sync History & Error Logs */}
      {statusData && statusData.syncHistory.length > 0 && (
        <div className="dp-card overflow-hidden">
          <div className="px-4 py-3 border-b border-[#EDF2FC] text-xs font-bold text-[#263247]">
            Synchronization History
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                <tr>
                  <th className="text-left px-4 py-2 font-semibold">Timestamp</th>
                  <th className="text-right px-4 py-2 font-semibold">Synced</th>
                  <th className="text-right px-4 py-2 font-semibold">Duplicates</th>
                  <th className="text-right px-4 py-2 font-semibold">Errors</th>
                  <th className="text-left px-4 py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5FF]">
                {statusData.syncHistory.map((h) => (
                  <tr key={h.id}>
                    <td className="px-4 py-2 font-mono text-[#64748B]">
                      {new Date(h.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-[#379E85]">{h.rowsSynced}</td>
                    <td className="px-4 py-2 text-right font-mono">{h.duplicateCount}</td>
                    <td className="px-4 py-2 text-right font-mono text-[#D64B4B]">{h.errorCount}</td>
                    <td className="px-4 py-2 capitalize">{h.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
