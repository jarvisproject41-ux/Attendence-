import React, { useState } from 'react';
import { Edit2, FolderKanban, Plus, Trash2, Users, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AuthUser, ClassItem } from '../types.ts';

interface ClassesViewProps {
  user: AuthUser;
  classes: ClassItem[];
  onRefresh: () => void;
  onOpenAttendance: (classId: number, divisionId: number) => void;
}

export const ClassesView: React.FC<ClassesViewProps> = ({
  user,
  classes,
  onRefresh,
  onOpenAttendance,
}) => {
  const isAdmin = user.role === 'admin';
  const [showModal, setShowModal] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassItem | null>(null);
  const [name, setName] = useState('');
  const [academicYear, setAcademicYear] = useState('2026-2027');
  const [capacity, setCapacity] = useState('60');
  const [description, setDescription] = useState('');
  const [divisionsInput, setDivisionsInput] = useState('A, B');
  const [newDivClassId, setNewDivClassId] = useState<number | null>(null);
  const [newDivName, setNewDivName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ClassItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingClass(null);
    setName('');
    setAcademicYear('2026-2027');
    setCapacity('60');
    setDescription('');
    setDivisionsInput('A, B');
    setError(null);
    setShowModal(true);
  };

  const openEdit = (cls: ClassItem) => {
    setEditingClass(cls);
    setName(cls.name);
    setAcademicYear(cls.academicYear);
    setCapacity(String(cls.capacity));
    setDescription(cls.description || '');
    setError(null);
    setShowModal(true);
  };

  const handleSaveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editingClass) {
        await apiRequest(`/api/classes/${editingClass.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            academicYear,
            capacity: Number(capacity) || 60,
            description,
          }),
        });
      } else {
        const divs = divisionsInput
          .split(',')
          .map((d) => d.trim().toUpperCase())
          .filter(Boolean);
        await apiRequest('/api/classes', {
          method: 'POST',
          body: JSON.stringify({
            name,
            academicYear,
            capacity: Number(capacity) || 60,
            description,
            divisions: divs.length > 0 ? divs : ['A'],
          }),
        });
      }
      setShowModal(false);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save class');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteClass = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await apiRequest(`/api/classes/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete class');
    } finally {
      setBusy(false);
    }
  };

  const handleAddDivision = async (classId: number) => {
    if (!newDivName.trim()) return;
    setError(null);
    try {
      await apiRequest(`/api/classes/${classId}/divisions`, {
        method: 'POST',
        body: JSON.stringify({ name: newDivName.trim().toUpperCase(), capacity: 40 }),
      });
      setNewDivClassId(null);
      setNewDivName('');
      onRefresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add division');
    }
  };

  return (
    <div className="max-w-5xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center shrink-0">
            <FolderKanban className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">All Classes</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              {isAdmin
                ? 'Manage classes, divisions, capacities, assigned teachers, and open class registers.'
                : 'Your assigned classes, divisions, and daily attendance registers.'}
            </p>
          </div>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={openCreate}
            className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Class</span>
          </button>
        )}
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {classes.length === 0 ? (
        <div className="dp-card p-10 text-center">
          <p className="text-sm font-semibold text-[#263247]">No classes found</p>
          <p className="text-xs text-[#64748B] mt-1">
            {isAdmin
              ? 'Create your first class (e.g., Class 10, Class 11 Science) to begin.'
              : 'Ask your Administrator to assign you to a class and division.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {classes.map((cls) => (
            <div
              key={cls.id}
              className="dp-card p-4 sm:p-5 flex flex-col justify-between transition-all hover:border-[#5B8DEF]/40"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-base font-bold text-[#263247]">
                        {cls.name}
                      </h2>
                      {cls.isDemo && (
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-[#F4CE62]/20 text-[#8A6709] font-medium">
                          Demo
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#64748B] mt-0.5">
                      AY {cls.academicYear} · Capacity {cls.capacity}
                    </div>
                  </div>

                  {isAdmin && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(cls)}
                        className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#5B8DEF] hover:bg-[#5B8DEF]/10 transition-colors"
                        title="Edit class"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(cls)}
                        className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#D64B4B] hover:bg-red-50 transition-colors"
                        title="Delete class"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Attendance & Enrollment Summary */}
                <div className="mt-3 pt-3 border-t border-[#EDF2FC] flex items-center justify-between text-xs text-[#64748B] tabular-nums">
                  <span className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span className="font-medium text-[#263247]">{cls.totalStudents} students</span>
                  </span>
                  <span>
                    Today:{' '}
                    <strong className="text-[#379E85] font-semibold">{cls.presentToday}</strong>{' '}
                    present ·{' '}
                    <strong className="text-[#D64B4B] font-semibold">{cls.absentToday}</strong>{' '}
                    absent
                  </span>
                </div>

                {/* Assigned Teachers */}
                {cls.teachers.length > 0 && (
                  <div className="mt-2 text-[11px] text-[#64748B]">
                    Teachers: {cls.teachers.map((t) => t.teacherName).join(', ')}
                  </div>
                )}

                {/* Divisions List */}
                <div className="mt-3 space-y-2">
                  {cls.divisions.map((div) => (
                    <div
                      key={div.id}
                      className="px-3 py-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70 flex items-center justify-between text-xs hover:bg-[#F1F5FF] transition-colors"
                    >
                      <div>
                        <span className="font-semibold text-[#263247]">Division {div.name}</span>
                        <span className="text-[#64748B] ml-2 font-mono">
                          {div.studentCount ?? 0} students ·{' '}
                          <span className="text-[#379E85]">{div.presentCount ?? 0} present</span>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenAttendance(cls.id, div.id)}
                        className="text-xs font-semibold text-[#5B8DEF] hover:underline"
                      >
                        Open Register →
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {isAdmin && (
                <div className="mt-3 pt-2.5 border-t border-[#EDF2FC]">
                  {newDivClassId === cls.id ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newDivName}
                        onChange={(e) => setNewDivName(e.target.value)}
                        placeholder="Division (e.g., C)"
                        className="flex-1 h-8 px-2.5 text-xs border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                      />
                      <button
                        type="button"
                        onClick={() => handleAddDivision(cls.id)}
                        className="h-8 px-3 rounded-xl bg-[#5B8DEF] text-white text-xs font-semibold"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewDivClassId(null)}
                        className="h-8 px-2 text-xs text-[#64748B]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setNewDivClassId(cls.id);
                        setNewDivName('');
                      }}
                      className="text-xs font-medium text-[#5B8DEF] hover:underline inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add division</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Class Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="dp-card w-full max-w-md p-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
              <h3 className="font-display text-base font-bold text-[#263247]">
                {editingClass ? 'Edit Class' : 'Create Class'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveClass} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Class Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g., Class 12 Science"
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">
                    Academic Year
                  </label>
                  <input
                    type="text"
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">
                    Capacity
                  </label>
                  <input
                    type="number"
                    value={capacity}
                    onChange={(e) => setCapacity(e.target.value)}
                    className="w-full h-9 px-3 text-sm font-mono border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              </div>
              {!editingClass && (
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">
                    Divisions (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={divisionsInput}
                    onChange={(e) => setDivisionsInput(e.target.value)}
                    placeholder="A, B, C, D"
                    className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div className="pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Saving...' : editingClass ? 'Save Changes' : 'Create Class'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="dp-card w-full max-w-sm p-5">
            <h3 className="font-display text-base font-bold text-[#263247]">
              Delete {deleteTarget.name}?
            </h3>
            <p className="text-xs text-[#64748B] mt-1.5">
              This will permanently remove the class, its divisions, enrolled students, and
              attendance records. This action cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDeleteClass}
                className="h-9 px-3.5 rounded-xl bg-[#EF6B6B] text-white text-xs font-semibold hover:bg-[#DC5555]"
              >
                Delete Class
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
