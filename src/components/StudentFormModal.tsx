import React, { useEffect, useRef, useState } from 'react';
import { Camera, Trash2, Upload, User, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { ClassItem, GeneratedStudentCredentials, StudentItem } from '../types.ts';

interface StudentFormModalProps {
  classes: ClassItem[];
  initialClassId?: number;
  initialDivisionId?: number;
  initialName?: string;
  editStudent?: StudentItem | null;
  onClose: () => void;
  onSaved: (credentials?: GeneratedStudentCredentials) => void;
}

const BLOOD_GROUPS = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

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
  const [admissionNumber, setAdmissionNumber] = useState(editStudent?.admissionNumber || '');
  const [admissionDate, setAdmissionDate] = useState(
    editStudent?.admissionDate || new Date().toISOString().slice(0, 10)
  );
  const [classId, setClassId] = useState<number>(
    editStudent?.classId || initialClassId || defaultCls?.id || 0
  );
  const selectedClass = classes.find((c) => c.id === classId) || defaultCls;
  const [divisionId, setDivisionId] = useState<number>(
    editStudent?.divisionId || initialDivisionId || selectedClass?.divisions[0]?.id || 0
  );
  const [isActive, setIsActive] = useState<boolean>(editStudent ? editStudent.isActive : true);

  // Parent & Contact Details
  const [fatherName, setFatherName] = useState(editStudent?.fatherName || '');
  const [motherName, setMotherName] = useState(editStudent?.motherName || '');
  const [guardianName, setGuardianName] = useState(editStudent?.guardianName || '');
  const [guardianContact, setGuardianContact] = useState(editStudent?.guardianContact || '');
  const [whatsappNumber, setWhatsappNumber] = useState(editStudent?.whatsappNumber || '');
  const [alternateMobile, setAlternateMobile] = useState(editStudent?.alternateMobile || '');
  const [emergencyContact, setEmergencyContact] = useState(editStudent?.emergencyContact || '');

  // Personal & Address Details
  const [gender, setGender] = useState(editStudent?.gender || '');
  const [dateOfBirth, setDateOfBirth] = useState(editStudent?.dateOfBirth || '');
  const [bloodGroup, setBloodGroup] = useState(editStudent?.bloodGroup || '');
  const [email, setEmail] = useState(editStudent?.email || '');
  const [phone, setPhone] = useState(editStudent?.phone || '');
  const [address, setAddress] = useState(editStudent?.address || '');
  const [city, setCity] = useState(editStudent?.city || '');
  const [stateName, setStateName] = useState(editStudent?.state || '');
  const [pinCode, setPinCode] = useState(editStudent?.pinCode || '');
  const [notes, setNotes] = useState(editStudent?.notes || '');

  // Photo state
  const [photoData, setPhotoData] = useState<string | null>(editStudent?.photoPreview || null);
  const [photoDirty, setPhotoDirty] = useState(false);
  const [photoConsent, setPhotoConsent] = useState(editStudent?.photoConsent || false);
  const [consentBy, setConsentBy] = useState(editStudent?.guardianName || '');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    if (editStudent && editStudent.hasPhoto && !editStudent.photoPreview) {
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
    setPhotoDirty(true);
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
        setPhotoDirty(true);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const validatePhonePattern = (val: string) => {
    const cleaned = val.replace(/[\s\-().]/g, '');
    if (!cleaned) return true;
    return /^(?:[6-9]\d{9}|0[6-9]\d{9}|91[6-9]\d{9}|\+91[6-9]\d{9}|\+[1-9]\d{7,14})$/.test(
      cleaned
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim().toLowerCase();
    const emailPattern = /^[^\s@<>()[\]\\,;:\s@"]+@[^\s@<>()[\]\\,;:\s@"]+\.[^\s@<>()[\]\\,;:\s@"]{2,}$/;

    if (!editStudent) {
      if (!photoData) {
        setError('A registered student photograph is required before saving.');
        return;
      }
      if (!photoConsent) {
        setError('Student or parent/guardian consent is required to store the photograph.');
        return;
      }
      if (!trimmedEmail || !emailPattern.test(trimmedEmail)) {
        setError(
          'Please enter a valid Student Gmail / email address. It will be used as the student Login ID.'
        );
        return;
      }
    } else if (trimmedEmail && !emailPattern.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    } else if (editStudent.userId && !trimmedEmail) {
      setError('Email address is required while this student has an active linked login account.');
      return;
    }

    const cleanedParentPhone = guardianContact.replace(/[\s\-().]/g, '');
    if (
      !cleanedParentPhone ||
      !/^(?:[6-9]\d{9}|0[6-9]\d{9}|91[6-9]\d{9}|\+91[6-9]\d{9}|\+[1-9]\d{7,14})$/.test(
        cleanedParentPhone
      )
    ) {
      setError(
        'Please enter a valid student-specific Parent / Guardian mobile number (10-digit Indian mobile or +XX format) for attendance SMS alerts.'
      );
      return;
    }

    if (!validatePhonePattern(whatsappNumber)) {
      setError('Please enter a valid WhatsApp number or leave it blank.');
      return;
    }
    if (!validatePhonePattern(alternateMobile)) {
      setError('Please enter a valid Alternate Mobile number or leave it blank.');
      return;
    }
    if (!validatePhonePattern(emergencyContact)) {
      setError('Please enter a valid Emergency Contact number or leave it blank.');
      return;
    }

    if (editStudent && photoDirty && photoData && !photoConsent) {
      setError('Please confirm photo consent before updating the student photograph.');
      return;
    }

    setBusy(true);
    try {
      const payload = {
        fullName,
        rollNumber,
        admissionNumber,
        admissionDate,
        classId,
        divisionId,
        isActive,
        fatherName,
        motherName,
        guardianName: guardianName || fatherName || motherName,
        guardianContact,
        whatsappNumber,
        alternateMobile,
        emergencyContact,
        gender,
        dateOfBirth,
        bloodGroup,
        email,
        phone,
        address,
        city,
        state: stateName,
        pinCode,
        notes,
      };

      if (editStudent) {
        await apiRequest(`/api/students/${editStudent.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        if (photoDirty && photoData && photoConsent) {
          await apiRequest(`/api/students/${editStudent.id}/photo`, {
            method: 'PUT',
            body: JSON.stringify({
              photoData,
              consentGiven: true,
              consentBy: consentBy || guardianName || fatherName || fullName,
            }),
          });
        }
        onSaved();
      } else {
        const res = await apiRequest<{ credentials?: GeneratedStudentCredentials }>('/api/students', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            email: trimmedEmail,
            photoData,
            photoConsent,
            consentBy: consentBy || guardianName || fatherName || fullName,
          }),
        });
        onSaved(res?.credentials);
      }
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save student');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto">
      <div className="dp-card w-full max-w-2xl p-5 my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
          <h3 className="font-display text-base font-bold text-[#263247]">
            {editStudent ? 'Edit Student Profile' : 'Register New Student'}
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
                Student Profile Photograph {!editStudent ? '*' : ''}
              </span>
              {photoData && (
                <button
                  type="button"
                  onClick={() => {
                    setPhotoData(null);
                    setPhotoDirty(true);
                  }}
                  className="text-xs text-[#D64B4B] hover:underline flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear Preview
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
                  <div className="flex flex-col items-center justify-center text-[#94A3B8]">
                    <User className="w-7 h-7" />
                    <span className="text-[10px] mt-0.5">No photo</span>
                  </div>
                )}
              </div>

              <div className="flex-1 space-y-2 w-full">
                {cameraError && <p className="text-[11px] text-[#D64B4B]">{cameraError}</p>}
                <div className="flex flex-wrap gap-2">
                  <label className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span>{photoData ? 'Change Photo' : 'Upload Photo'}</span>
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
                    and visual attendance verification.
                  </span>
                </label>
              </div>
            </div>
          </div>

          {/* ACADEMIC DETAILS */}
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-[#263247]">Academic Details</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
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
                <label className="block text-xs font-medium text-[#263247] mb-1">Section *</label>
                <select
                  value={divisionId}
                  onChange={(e) => setDivisionId(Number(e.target.value))}
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
                >
                  {(selectedClass?.divisions || []).map((d) => (
                    <option key={d.id} value={d.id}>
                      Section {d.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Status</label>
                <select
                  value={isActive ? 'active' : 'inactive'}
                  onChange={(e) => setIsActive(e.target.value === 'active')}
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl bg-white focus:outline-none focus:border-[#5B8DEF]"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Admission Number
                </label>
                <input
                  type="text"
                  value={admissionNumber}
                  onChange={(e) => setAdmissionNumber(e.target.value)}
                  placeholder="ADM-2026-0051"
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Admission Date
                </label>
                <input
                  type="date"
                  value={admissionDate}
                  onChange={(e) => setAdmissionDate(e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>
            </div>
          </div>

          {/* PARENT & CONTACT DETAILS */}
          <div className="pt-3 border-t border-[#EDF2FC] space-y-2.5">
            <div className="text-xs font-bold text-[#263247]">Parent &amp; Contact Details</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Father&apos;s Name
                </label>
                <input
                  type="text"
                  value={fatherName}
                  onChange={(e) => setFatherName(e.target.value)}
                  placeholder="e.g., Rajesh Sharma"
                  className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Mother&apos;s Name
                </label>
                <input
                  type="text"
                  value={motherName}
                  onChange={(e) => setMotherName(e.target.value)}
                  placeholder="e.g., Sunita Sharma"
                  className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Parent / Guardian Name
                </label>
                <input
                  type="text"
                  value={guardianName}
                  onChange={(e) => {
                    setGuardianName(e.target.value);
                    if (!consentBy) setConsentBy(e.target.value);
                  }}
                  placeholder="Primary guardian"
                  className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Parent Mobile * (SMS)
                </label>
                <input
                  type="tel"
                  required
                  value={guardianContact}
                  onChange={(e) => setGuardianContact(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  WhatsApp Number
                </label>
                <input
                  type="tel"
                  value={whatsappNumber}
                  onChange={(e) => setWhatsappNumber(e.target.value)}
                  placeholder="Same as parent if blank"
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Alternate Mobile
                </label>
                <input
                  type="tel"
                  value={alternateMobile}
                  onChange={(e) => setAlternateMobile(e.target.value)}
                  placeholder="Optional"
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Emergency Contact
                </label>
                <input
                  type="tel"
                  value={emergencyContact}
                  onChange={(e) => setEmergencyContact(e.target.value)}
                  placeholder="Optional"
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  {!editStudent
                    ? 'Student Gmail Address *'
                    : editStudent.userId
                      ? 'Student Gmail (Login ID) *'
                      : 'Gmail / Email Address'}
                </label>
                <input
                  type="email"
                  required={!editStudent || Boolean(editStudent.userId)}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="student@gmail.com"
                  className="w-full h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
                {!editStudent ? (
                  <p className="text-[10.5px] text-[#64748B] mt-1 leading-snug">
                    Used as Login ID. Password is generated automatically.
                  </p>
                ) : editStudent.userId ? (
                  <p className="text-[10.5px] text-[#64748B] mt-1 leading-snug">
                    Updating this also updates the student&apos;s sign-in email.
                  </p>
                ) : null}
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Student Phone (Optional)
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full h-9 px-3 text-xs font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>
            </div>
          </div>

          {/* PERSONAL & ADDRESS DETAILS */}
          <div className="pt-3 border-t border-[#EDF2FC] space-y-2.5">
            <div className="text-xs font-bold text-[#263247]">
              Personal &amp; Residential Details
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Gender</label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                >
                  <option value="">Select</option>
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Date of Birth</label>
                <input
                  type="date"
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">Blood Group</label>
                <select
                  value={bloodGroup}
                  onChange={(e) => setBloodGroup(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                >
                  {BLOOD_GROUPS.map((bg) => (
                    <option key={bg || 'none'} value={bg}>
                      {bg || 'Optional'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] text-[#64748B] mb-1">Complete Address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="House/Flat No., Street, Locality"
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">State</label>
                <input
                  type="text"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#64748B] mb-1">PIN Code</label>
                <input
                  type="text"
                  value={pinCode}
                  onChange={(e) => setPinCode(e.target.value)}
                  className="w-full h-8 px-2.5 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                />
              </div>
              <div className="sm:col-span-3">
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
