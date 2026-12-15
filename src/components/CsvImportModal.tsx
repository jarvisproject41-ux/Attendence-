import React, { useState } from 'react';
import { Upload, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { parseCsvText } from '../lib/exportUtils.ts';
import type { ClassItem } from '../types.ts';

interface CsvImportModalProps {
  classes: ClassItem[];
  defaultClassId?: number;
  defaultDivisionId?: number;
  onClose: () => void;
  onImported: () => void;
}

export const CsvImportModal: React.FC<CsvImportModalProps> = ({
  classes,
  defaultClassId,
  defaultDivisionId,
  onClose,
  onImported,
}) => {
  const [fileName, setFileName] = useState('students.csv');
  const [csvText, setCsvText] = useState('');
  const [parsedRows, setParsedRows] = useState<Array<Record<string, string>>>([]);
  const [classId, setClassId] = useState<number>(defaultClassId || classes[0]?.id || 0);
  const selectedClass = classes.find((c) => c.id === classId) || classes[0];
  const [divisionId, setDivisionId] = useState<number>(
    defaultDivisionId || selectedClass?.divisions[0]?.id || 0
  );
  const [result, setResult] = useState<{
    totalRows: number;
    importedCount: number;
    skippedCount: number;
    errors: string[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      setCsvText(text);
      setParsedRows(parseCsvText(text));
    };
    reader.readAsText(file);
  };

  const handleTextChange = (val: string) => {
    setCsvText(val);
    setParsedRows(parseCsvText(val));
  };

  const handleImport = async () => {
    if (parsedRows.length === 0) {
      setError('No valid student rows found in CSV.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest<{
        totalRows: number;
        importedCount: number;
        skippedCount: number;
        errors: string[];
      }>('/api/students/import-csv', {
        method: 'POST',
        body: JSON.stringify({
          rows: parsedRows,
          defaultClassId: classId,
          defaultDivisionId: divisionId,
          fileName,
        }),
      });
      setResult(res);
      if (res.importedCount > 0) onImported();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-xl p-5 my-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
          <div>
            <h3 className="font-display text-base font-bold text-[#263247]">
              Import Students from CSV
            </h3>
            <p className="text-xs text-[#64748B] mt-0.5">
              Expected columns: Student Name, Roll Number, Admission Number, Class, Section, Father Name, Mother Name, Parent Mobile, WhatsApp Number, Email.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Default Class
              </label>
              <select
                value={classId}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setClassId(id);
                  const cls = classes.find((c) => c.id === id);
                  if (cls?.divisions[0]) setDivisionId(cls.divisions[0].id);
                }}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Default Section
              </label>
              <select
                value={divisionId}
                onChange={(e) => setDivisionId(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white"
              >
                {(selectedClass?.divisions || []).map((d) => (
                  <option key={d.id} value={d.id}>
                    Section {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex flex-col items-center justify-center border border-dashed border-[#5B8DEF]/50 rounded-2xl p-4 bg-[#F8FAFF]/60 hover:bg-[#F1F5FF] cursor-pointer transition-colors">
            <Upload className="w-5 h-5 text-[#5B8DEF] mb-1.5" />
            <span className="text-xs font-semibold text-[#263247]">
              Choose CSV file ({fileName})
            </span>
            <span className="text-[11px] text-[#64748B] mt-0.5">
              Or paste CSV content below
            </span>
            <input type="file" accept=".csv,text/csv" onChange={handleFile} className="hidden" />
          </label>

          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => handleTextChange(e.target.value)}
            placeholder={`Student Name,Roll Number,Admission Number,Parent Mobile,WhatsApp Number,Email\nSiddharth Rao,106,ADM-2026-0106,+919876543210,+919876543210,siddharth@school.edu`}
            className="w-full p-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
          />

          {parsedRows.length > 0 && (
            <div className="border border-[#E5ECF8] rounded-xl max-h-40 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                  <tr>
                    <th className="text-left px-2.5 py-1.5 font-semibold">Name</th>
                    <th className="text-left px-2.5 py-1.5 font-semibold">Roll</th>
                    <th className="text-left px-2.5 py-1.5 font-semibold">Email</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5FF]">
                  {parsedRows.slice(0, 8).map((r, i) => (
                    <tr key={i}>
                      <td className="px-2.5 py-1.5">{r.fullName || '—'}</td>
                      <td className="px-2.5 py-1.5 font-mono">{r.rollNumber || '—'}</td>
                      <td className="px-2.5 py-1.5 text-[#64748B]">{r.email || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {parsedRows.length > 8 && (
                <div className="px-2.5 py-1 text-[11px] text-[#64748B] bg-[#F8FAFF]">
                  + {parsedRows.length - 8} more rows
                </div>
              )}
            </div>
          )}

          {result && (
            <div className="p-3 rounded-xl border border-[#55BFA5]/40 bg-[#55BFA5]/10 text-xs space-y-1">
              <div className="font-semibold text-[#263247]">
                Imported {result.importedCount} of {result.totalRows} · Skipped{' '}
                {result.skippedCount} duplicate(s)
              </div>
              {result.errors.length > 0 && (
                <ul className="list-disc pl-4 text-[#64748B] max-h-24 overflow-y-auto">
                  {result.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="mt-4 pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF]"
          >
            Close
          </button>
          <button
            type="button"
            disabled={busy || parsedRows.length === 0}
            onClick={handleImport}
            className="h-9 px-4 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold hover:bg-[#4A7CE0] disabled:opacity-50 shadow-xs"
          >
            {busy ? 'Importing...' : `Import ${parsedRows.length} Student(s)`}
          </button>
        </div>
      </div>
    </div>
  );
};
