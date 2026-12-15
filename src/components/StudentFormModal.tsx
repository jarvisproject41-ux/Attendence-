import React, { useEffect, useRef, useState } from 'react';
import { Camera, Trash2, Upload, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { ClassItem, StudentItem } from '../types.ts';

interface StudentFormModalProps {
  classes: ClassItem[];
  initialClassId?: number;
  initialDivisionId?: number;
  initialName?: string;
  editStudent?: StudentItem | null;
  onClose: () => void;
  onSaved: () => void;
}

export const StudentFormModal: React.FC<StudentFormModalProps> = ({
  classes,
  initialClassId,
  initialDivisionId,
  initialName = '',
  editStudent = null,
  onClose,
  onSaved,
}) => {
  const defaultCls =
    classes.find((c) => c.id === (editStudent?.classId || initialClassId)) || classes[0];
  const [fullName, setFullName] = useState(editStudent?.fullName || initialName);
  const [rollNumber, setRollNumber] = useState(editStudent?.rollNumber || '');
  const [classId, setClassId] = useState<number>(
    editStudent?.classId || initialClassId || defaultCls?.id || 0
  );
  const selectedClass = classes.find((c) => c.id === classId) || defaultCls;
  const [divisionId, setDivisionId] = useState<number>(
    editStudent?.divisionId || initialDivisionId || selectedClass?.divisions[0]?.id || 0
  );
  const [email, setEmail] = useState(editStudent?.email || '');
  const [phone, setPhone] = useState(editStudent?.phone || '');
  const [guardianName, setGuardianName] = useState(editStudent?.guardianName || '');
  const [guardianContact, setGuardianContact] = useState(editStudent?.guardianContact || '');
  const [address, setAddress] = useState(editStudent?.address || '');
  const [dateOfBirth, setDateOfBirth] = useState(editStudent?.dateOfBirth || '');
  const [admissionNumber, setAdmissionNumber] = useState(editStudent?.admissionNumber || '');
  const [notes, setNotes] = useState(editStudent?.notes || '');
  const [photoData, setPhotoData] = useState<string | null>(null);
  const [photoConsent, setPhotoConsent] = useState(editStudent?.photoConsent || false);
  const [consentBy, setConsentBy] = useState(editStudent?.guardianName || '');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (editStudent && editStudent.hasPhoto) {
      apiRequest<{ imageData: string }>(`/api/students/${editStudent.id}/photo`)
        .then((res) => setPhotoData(res.imageData))
        .catch(() => {
          // ignore
        });
    }
  }, [editStudent]);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => () => stopCamera(), []);

  const startCamera = async () => {
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'user' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
      }, 50);
    } catch {
      setCameraError('Unable to access camera. Please upload a photograph file instead.');
    }
  };

  const captureFromCamera = () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    const ratio = video.videoHeight / (video.videoWidth || 1);
    canvas.height = Math.round(400 * ratio) || 300;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setPhotoData(canvas.toDataURL('image/jpeg', 0.85));
    stopCamera();
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 480;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setPhotoData(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!editStudent) {
      if (!photoData) {
        setError('A registered student photograph is required before saving.');
        return;
      }
      if (!photoConsent) {
        setError('Student or parent/guardian consent is required to store the photograph.');
        return;
      }
    }

    setBusy(true);
    try {
      if (editStudent) {
        await apiRequest(`/api/students/${editStudent.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName,
            rollNumber,
            classId,
            divisionId,
            email,
            phone,
            guardianName,
            guardianContact,
            address,
            dateOfBirth,
            admissionNumber,
            notes,
          }),
        });
        if (photoData && photoConsent) {
          await apiRequest(`/api/students/${editStudent.id}/photo`, {
            method: 'PUT',
            body: JSON.stringify({
              photoData,
              consentGiven: true,
              consentBy: consentBy || guardianName || fullName,
            }),
          });
        }
      } else {
        await apiRequest('/api/students', {
          method: 'POST',
          body: JSON.stringify({
            fullName,
            rollNumber,
            classId,
            divisionId,
            photoData,
            photoConsent,
            consentBy: consentBy || guardianName || fullName,
            email,
            phone,
            guardianName,
            guardianContact,
            address,
            dateOfBirth,
            admissionNumber,
            notes,
          }),
        });
      }
      onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save student');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-xl p-5 my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
          <h3 className="font-display text-base font-bold text-[#263247]">
            {editStudent ? 'Edit Student Record' : 'Register New Student'}
          </h3>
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

        {error && (
          <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* PHOTO REGISTRATION */}
          <div className="border border-[#E5ECF8] rounded-2xl p-3.5 bg-[#F8FAFF]/60">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-[#263247]">
                Registered Student Photograph *
              </span>
              {photoData && (
                <button
                  type="button"
                  onClick={() => setPhotoData(null)}
                  className="text-xs text-[#D64B4B] hover:underline flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove
                </button>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-4">
              <div className="w-24 h-24 rounded-2xl border border-[#DCE5F5] bg-white overflow-hidden flex items-center justify-center shrink-0">
                {cameraActive ? (
                  <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
                ) : photoData ? (
                  <img src={photoData} alt="Preview" className="w-full h-full object-cover" />
                ) : (
                  <span className="text-[11px] text-[#94A3B8] text-center px-2">No photo</span>
                )}
              </div>

              <div className="flex-1 space-y-2 w-full">
                {cameraError && <p className="text-[11px] text-[#D64B4B]">{cameraError}</p>}
                <div className="flex flex-wrap gap-2">
                  <label className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span>Upload Photo</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                  </label>

                  {!cameraActive ? (
                    <button
                      type="button"
                      onClick={startCamera}
                      className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center gap-1.5"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#55BFA5]" />
                      <span>Use Camera</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={captureFromCamera}
                        className="h-8 px-3 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold"
                      >
                        Capture
                      </button>
                      <button
                        type="button"
                        onClick={stopCamera}
                        className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white text-xs"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>

                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={photoConsent}
                    onChange={(e) => setPhotoConsent(e.target.checked)}
                    className="mt-0.5 rounded border-[#DCE5F5] text-[#5B8DEF]"
                  />
                  <span className="text-[11px] text-[#64748B] leading-snug">
                    Student / Parent or Guardian consent obtained for secure private photo storage
                    and manual visual attendance verification.
                  </span>
                </label>
              </div>
            </div>
          </div>

          {/* REQUIRED FIELDS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Student Full Name *
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g., Aarav Sharma"
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">
                Roll Number *
              </label>
              <input
                type="text"
                required
                value={rollNumber}
                onChange={(e) => setRollNumber(e.target.value)}
                placeholder="e.g., 106"
                className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">Class *</label>
              <select
                value={classId}
                onChange={(e) => {
                  const nextId = Number(e.target.value);
                  setClassId(nextId);
                  const cls = classes.find((c) => c.id === nextId);
                  if (cls && cls.divisions[0]) setDivisionId(cls.divisions[0].id);
                }}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#263247] mb-1">Division *</label>
              <select
                value={divisionId}
                onChange={(e) => setDivisionId(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
              >
                {(selectedClass?.divisions || []).map((d) => (
                  <option key={d.id} value={d.id}>
                    Division {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* OPTIONAL FIELDS */}
          <div className="pt-2 border-t border-[#EDF2FC]">
            <div className="text-xs font-semibold text-[#64748B] mb-2.5">
              Optional Contact &amp; Profile Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Phone Number</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">
                  Parent / Guardian Name
                </label>
                <input
                  type="text"
                  value={guardianName}
                  onChange={(e) => {
                    setGuardianName(e.target.value);
                    if (!consentBy) setConsentBy(e.target.value);
                  }}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">
                  Parent / Guardian Mobile (for SMS alerts)
                </label>
                <input
                  type="text"
                  value={guardianContact}
                  onChange={(e) => setGuardianContact(e.target.value)}
                  placeholder="e.g., +91 98100 20101"
                  className="w-full h-8 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Admission Number</label>
                <input
                  type="text"
                  value={admissionNumber}
                  onChange={(e) => setAdmissionNumber(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Date of Birth</label>
                <input
                  type="date"
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-[#64748B] mb-1">Address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] text-[#64748B] mb-1">Additional Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247] hover:bg-[#F8FAFF]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-9 px-4 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold hover:bg-[#4A7CE0] disabled:opacity-50 shadow-xs"
            >
              {busy ? 'Saving...' : editStudent ? 'Save Changes' : 'Register Student'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
