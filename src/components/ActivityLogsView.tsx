import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Search } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { ActivityLogItem } from '../types.ts';

export const ActivityLogsView: React.FC = () => {
  const [logs, setLogs] = useState<ActivityLogItem[]>([]);
  const [search, setSearch] = useState('');
  const [resultFilter, setResultFilter] = useState('');
  const [loading, setLoading] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      if (resultFilter) params.set('result', resultFilter);
      const res = await apiRequest<{ logs: ActivityLogItem[] }>(
        `/api/system/activity-logs?${params.toString()}`
      );
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  }, [search, resultFilter]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-[#55BFA5]/15 text-[#379E85] flex items-center justify-center shrink-0">
          <Activity className="w-5 h-5" />
        </div>
        <div>
          <h1 className="font-display text-xl font-bold text-[#263247]">Activity Logs</h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Real audit trail of attendance confirmations, rejections, QR scans, student edits, and imports.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by user, action, student, or method..."
            className="w-full h-9 pl-8 pr-3 text-xs border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
          />
        </div>
        <select
          value={resultFilter}
          onChange={(e) => setResultFilter(e.target.value)}
          className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247]"
        >
          <option value="">All Results</option>
          <option value="Success">Success</option>
          <option value="Present">Present</option>
          <option value="Absent">Absent</option>
          <option value="Invalid Pass">Invalid Pass</option>
          <option value="Revoked">Revoked</option>
        </select>
      </div>

      <div className="dp-card overflow-hidden">
        {loading && logs.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#94A3B8]">Loading activity logs...</div>
        ) : logs.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#64748B]">
            No matching activity events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Date &amp; Time</th>
                  <th className="text-left px-4 py-2.5 font-semibold">User</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Action</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Reference</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Verification Method</th>
                  <th className="text-left px-4 py-2.5 font-semibold">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5FF]">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#F8FAFF]/70 transition-colors">
                    <td className="px-4 py-2.5 font-mono text-[#64748B] whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-[#263247]">{log.userName}</td>
                    <td className="px-4 py-2.5 text-[#263247]">{log.action}</td>
                    <td className="px-4 py-2.5 text-[#64748B]">{log.referenceText || '—'}</td>
                    <td className="px-4 py-2.5 text-[#64748B]">
                      {log.verificationMethod || '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium">
                      <span
                        className={
                          log.result.toLowerCase().includes('reject') ||
                          log.result.toLowerCase().includes('invalid') ||
                          log.result.toLowerCase().includes('revok') ||
                          log.result.toLowerCase().includes('absent')
                            ? 'text-[#D64B4B]'
                            : log.result === 'Present' || log.result === 'Success'
                              ? 'text-[#379E85]'
                              : 'text-[#5B8DEF]'
                        }
                      >
                        {log.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
