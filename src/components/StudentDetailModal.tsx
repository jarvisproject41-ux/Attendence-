import React, { useEffect, useState } from 'react';
import { QrCode, Trash2, Upload, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { QrPassModal } from './QrPassModal.tsx';

interface StudentDetailModalProps {
  studentId: number;
  isAdmin: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

interface StudentDetailResponse {
  student: {
    id: number;
    studentCode: string;
    fullName: string;
    rollNumber: string;
    className: string;
    divisionName: string;
    email: string;
    phone: string;
    guardianName: string;
    guardianContact: string;
    address: string;
    dateOfBirth: string;
    admissionNumber: string;
    notes: string;
    photoConsent: boolean;
    isDemo: boolean;
  };
  photoMeta: {
    consentGiven: boolean;
    consentBy: string;
    retentionDays: number;
  } | null;
  qrPass: {
    tokenValue: string;
    status: string;
  } | null;
  history: Array<{
    id: number;
    attendanceDate: string;
    status: string;
    checkInTime: string | null;
    checkOutTime?: string | null;
    verificationMethod: string | null;
    verificationStatus: string | null;
  }>;
}

export const StudentDetailModal: React.FC<StudentDetailModalProps> = ({
  studentId,
  isAdmin,
  onClose,
  onUpdated,
}) => {
  const [data, setData] = useState<StudentDetailResponse | null>(null);
  const [photoSrc, setPhotoSrc] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const detail = await apiRequest<StudentDetailResponse>(`/api/students/${studentId}`);
      setData(detail);
      if (detail.photoMeta) {
        try {
          const p = await apiRequest<{ imageData: string }>(`/api/students/${studentId}/photo`);
          setPhotoSrc(p.imageData);
        } catch {
          setPhotoSrc(null);
        }
      } else {
        setPhotoSrc(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load student details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [studentId]);

  const handleReplacePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !data) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await apiRequest(`/api/students/${studentId}/photo`, {
          method: 'PUT',
          body: JSON.stringify({
            photoData: String(reader.result),
            consentGiven: true,
            consentBy: data.student.guardianName || data.student.fullName,
          }),
        });
        await load();
        onUpdated();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Failed to replace photo');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDeletePhoto = async () => {
    try {
      await apiRequest(`/api/students/${studentId}/photo`, { method: 'DELETE' });
      setPhotoSrc(null);
      await load();
      onUpdated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete photo');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-2xl p-5 my-auto max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
          <h3 className="font-display text-base font-bold text-[#263247]">
            Student Profile &amp; Attendance History
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247] hover:bg-[#F8FAFF]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && (
          <div className="py-12 text-center text-xs text-[#64748B]">Loading profile...</div>
        )}
        {error && (
          <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        {!loading && data && (
          <div className="mt-4 space-y-5">
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              <div className="w-24 h-24 rounded-2xl border border-[#DCE5F5] bg-[#EEF3FE] overflow-hidden flex items-center justify-center shrink-0">
                {photoSrc ? (
                  <img
                    src={photoSrc}
                    alt={data.student.fullName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-lg font-bold text-[#4373D6]">
                    {data.student.fullName
                      .split(' ')
                      .map((p) => p[0])
                      .join('')
                      .slice(0, 2)}
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-display text-base font-bold text-[#263247]">
                      {data.student.fullName}
                    </h4>
                    <div className="text-xs text-[#64748B] font-mono mt-0.5">
                      {data.student.studentCode} · Roll {data.student.rollNumber} ·{' '}
                      {data.student.className} - {data.student.divisionName}
                    </div>
                  </div>
                  {data.qrPass && (
                    <button
                      type="button"
                      onClick={() => setShowQrModal(true)}
                      className="h-8 px-3 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-xs font-semibold text-[#5B8DEF] flex items-center gap-1.5"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      <span>QR Pass</span>
                    </button>
                  )}
                </div>

                {isAdmin && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <label className="h-7 px-2.5 rounded-xl border border-[#DCE5F5] hover:bg-[#F8FAFF] text-[11px] font-medium text-[#263247] flex items-center gap-1 cursor-pointer">
                      <Upload className="w-3 h-3 text-[#5B8DEF]" />
                      <span>{photoSrc ? 'Replace Photo' : 'Upload Photo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleReplacePhoto}
                        className="hidden"
                      />
                    </label>
                    {photoSrc && (
                      <button
                        type="button"
                        onClick={handleDeletePhoto}
                        className="h-7 px-2.5 rounded-xl border border-[#EF6B6B]/40 text-[#D64B4B] hover:bg-red-50 text-[11px] font-medium flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Delete Photo</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 rounded-2xl border border-[#E5ECF8] bg-[#F8FAFF]/60 text-xs">
              <div>
                <div className="text-[#64748B]">Email</div>
                <div className="text-[#263247] truncate font-medium">
                  {data.student.email || '—'}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Phone</div>
                <div className="text-[#263247] font-mono">{data.student.phone || '—'}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Guardian</div>
                <div className="text-[#263247]">{data.student.guardianName || '—'}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Guardian Contact</div>
                <div className="text-[#263247] font-mono">
                  {data.student.guardianContact || '—'}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Admission No.</div>
                <div className="text-[#263247] font-mono">
                  {data.student.admissionNumber || '—'}
                </div>
              </div>
              <div>
                <div className="text-[#64748B]">Photo Consent</div>
                <div className="text-[#379E85] font-medium">
                  {data.student.photoConsent ? 'Recorded' : 'Not on file'}
                </div>
              </div>
            </div>

            <div>
              <h5 className="font-display text-xs font-bold text-[#263247] mb-2">
                Attendance History
              </h5>
              {data.history.length === 0 ? (
                <div className="p-6 border border-[#E5ECF8] rounded-2xl text-center text-xs text-[#64748B]">
                  No attendance records logged yet.
                </div>
              ) : (
                <div className="border border-[#E5ECF8] rounded-2xl overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                      <tr>
                        <th className="text-left font-semibold px-3 py-2">Date</th>
                        <th className="text-left font-semibold px-3 py-2">Status</th>
                        <th className="text-left font-semibold px-3 py-2">Check-in</th>
                        <th className="text-left font-semibold px-3 py-2">Check-out</th>
                        <th className="text-left font-semibold px-3 py-2">Verification</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1F5FF]">
                      {data.history.map((h) => (
                        <tr key={h.id}>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.attendanceDate}
                          </td>
                          <td className="px-3 py-2 capitalize">
                            <span
                              className={
                                h.status === 'present'
                                  ? 'text-[#379E85] font-medium'
                                  : h.status === 'absent'
                                    ? 'text-[#D64B4B] font-medium'
                                    : 'text-[#64748B]'
                              }
                            >
                              {h.status.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.checkInTime
                              ? new Date(h.checkInTime).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#64748B]">
                            {h.checkOutTime
                              ? new Date(h.checkOutTime).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          <td className="px-3 py-2 text-[#64748B]">
                            {(h.verificationMethod || 'manual_register').replace(/_/g, ' ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {showQrModal && data?.qrPass && (
        <QrPassModal
          title={data.student.fullName}
          subtitle={`Roll ${data.student.rollNumber} · ${data.student.className} - ${data.student.divisionName}`}
          tokenValue={data.qrPass.tokenValue}
          status={data.qrPass.status}
          studentId={data.student.id}
          canManage={isAdmin}
          onClose={() => setShowQrModal(false)}
          onPassChanged={() => load()}
        />
      )}
    </div>
  );
};
