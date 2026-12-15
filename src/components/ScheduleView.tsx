import React, { useCallback, useEffect, useState } from 'react';
import { Calendar, CalendarDays, List, Plus, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AuthUser, ClassItem, ScheduleItem, TeacherItem } from '../types.ts';

interface ScheduleViewProps {
  user: AuthUser;
  classes: ClassItem[];
  teachers: TeacherItem[];
}

const WEEKDAYS = [
  { id: 1, label: 'Monday', short: 'Mon' },
  { id: 2, label: 'Tuesday', short: 'Tue' },
  { id: 3, label: 'Wednesday', short: 'Wed' },
  { id: 4, label: 'Thursday', short: 'Thu' },
  { id: 5, label: 'Friday', short: 'Fri' },
  { id: 6, label: 'Saturday', short: 'Sat' },
];

export const ScheduleView: React.FC<ScheduleViewProps> = ({ user, classes, teachers }) => {
  const isAdmin = user.role === 'admin';
  const [viewMode, setViewMode] = useState<'weekly' | 'list'>('weekly');
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [filterClassId, setFilterClassId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [classId, setClassId] = useState<number>(classes[0]?.id || 0);
  const selectedCls = classes.find((c) => c.id === classId) || classes[0];
  const [divisionId, setDivisionId] = useState<number>(selectedCls?.divisions[0]?.id || 0);
  const [subjectName, setSubjectName] = useState('');
  const [teacherId, setTeacherId] = useState<number>(teachers[0]?.id || 0);
  const [weekday, setWeekday] = useState<number>(new Date().getDay() || 1);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('09:50');
  const [roomNumber, setRoomNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = filterClassId ? `?classId=${filterClassId}` : '';
      const res = await apiRequest<{ schedules: ScheduleItem[] }>(`/api/schedules${qs}`);
      setSchedules(res.schedules);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load schedules');
    } finally {
      setLoading(false);
    }
  }, [filterClassId]);

  useEffect(() => {
    loadSchedules();
  }, [loadSchedules]);

  useEffect(() => {
    if (!classId && classes[0]) {
      setClassId(classes[0].id);
      if (classes[0].divisions[0]) setDivisionId(classes[0].divisions[0].id);
    }
    if (!teacherId && teachers[0]) {
      setTeacherId(teachers[0].id);
    }
  }, [classes, teachers, classId, teacherId]);

  const todayWeekday = new Date().getDay();
  const todaysClasses = schedules.filter((s) => s.weekday === todayWeekday);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setBusy(true);
    try {
      await apiRequest('/api/schedules', {
        method: 'POST',
        body: JSON.stringify({
          classId,
          divisionId,
          subjectName,
          teacherId,
          weekday,
          startTime,
          endTime,
          roomNumber,
        }),
      });
      setShowAdd(false);
      setSubjectName('');
      setRoomNumber('');
      await loadSchedules();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to create timetable entry');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/api/schedules/${id}`, { method: 'DELETE' });
      await loadSchedules();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to delete schedule entry');
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#A78BFA]/15 text-[#7C5CE6] flex items-center justify-center shrink-0">
            <CalendarDays className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">Class Schedule</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              Weekly timetable, today&apos;s classes, and overlap-checked teacher allocations.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterClassId}
            onChange={(e) => setFilterClassId(e.target.value)}
            className="h-9 px-3 text-xs border border-[#DCE5F5] rounded-xl bg-white text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
          >
            <option value="">All Classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <div className="flex items-center p-0.5 bg-[#EDF2FC] rounded-xl border border-[#DCE5F5]">
            <button
              type="button"
              onClick={() => setViewMode('weekly')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors ${
                viewMode === 'weekly'
                  ? 'bg-white text-[#5B8DEF] shadow-xs'
                  : 'text-[#64748B]'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Weekly</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors ${
                viewMode === 'list' ? 'bg-white text-[#5B8DEF] shadow-xs' : 'text-[#64748B]'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>List</span>
            </button>
          </div>

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setShowAdd(true);
              }}
              className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Entry</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Today's Classes */}
      <div className="dp-card p-4 sm:p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-xs font-bold text-[#263247] flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#55BFA5]" />
            <span>Today&apos;s Classes</span>
          </h2>
          <span className="text-[11px] font-mono text-[#5B8DEF]">
            {new Date().toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
            })}
          </span>
        </div>
        {todaysClasses.length === 0 ? (
          <p className="text-xs text-[#64748B]">No saved timetable entries scheduled for today.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {todaysClasses.map((s) => (
              <div
                key={s.id}
                className="p-3 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/70 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#263247]">{s.subjectName}</span>
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-[#A78BFA]/15 text-[#6D4CE0]">
                    {s.startTime}–{s.endTime}
                  </span>
                </div>
                <div className="text-[#64748B] mt-1">
                  {s.className} - {s.divisionName} · {s.teacherName}
                </div>
                {s.roomNumber && (
                  <div className="text-[11px] text-[#94A3B8] mt-0.5">{s.roomNumber}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Weekly Calendar Grid or List */}
      {loading && schedules.length === 0 ? (
        <div className="py-10 text-center text-xs text-[#94A3B8]">Loading timetable...</div>
      ) : viewMode === 'weekly' ? (
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {WEEKDAYS.map((day) => {
            const items = schedules.filter((s) => s.weekday === day.id);
            const isToday = todayWeekday === day.id;
            return (
              <div
                key={day.id}
                className={`dp-card flex flex-col min-h-[220px] ${
                  isToday ? 'ring-1 ring-[#5B8DEF]/40' : ''
                }`}
              >
                <div
                  className={`px-3 py-2 border-b border-[#EDF2FC] text-xs font-bold flex items-center justify-between rounded-t-2xl ${
                    isToday ? 'bg-[#5B8DEF] text-white' : 'bg-[#F8FAFF] text-[#263247]'
                  }`}
                >
                  <span>{day.label}</span>
                  <span className="font-mono text-[11px] opacity-80">{items.length}</span>
                </div>
                <div className="p-2 space-y-2 flex-1">
                  {items.length === 0 ? (
                    <div className="text-[11px] text-[#94A3B8] p-2">No sessions</div>
                  ) : (
                    items.map((item) => (
                      <div
                        key={item.id}
                        className="p-2.5 rounded-xl border border-[#E5ECF8] bg-[#F8FAFF]/60 text-xs group hover:border-[#5B8DEF]/40 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-1">
                          <span className="font-mono text-[11px] text-[#5B8DEF]">
                            {item.startTime}–{item.endTime}
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleDelete(item.id)}
                              className="text-[#94A3B8] hover:text-[#D64B4B]"
                              title="Delete entry"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                        <div className="font-semibold text-[#263247] mt-1">
                          {item.subjectName}
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          {item.className} {item.divisionName}
                        </div>
                        <div className="text-[11px] text-[#94A3B8] truncate">
                          {item.teacherName}
                          {item.roomNumber ? ` · ${item.roomNumber}` : ''}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="dp-card overflow-hidden">
          {schedules.length === 0 ? (
            <div className="p-10 text-center text-xs text-[#64748B]">
              No saved timetable entries yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFF] border-b border-[#E5ECF8] text-[#64748B]">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-semibold">Day</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Time</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Class &amp; Division</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Subject</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Teacher</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Room</th>
                    {isAdmin && <th className="text-right px-4 py-2.5 font-semibold">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5FF]">
                  {schedules.map((s) => (
                    <tr key={s.id} className="hover:bg-[#F8FAFF]/70">
                      <td className="px-4 py-2.5 font-semibold text-[#263247]">
                        {WEEKDAYS.find((w) => w.id === s.weekday)?.label || 'Sunday'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#5B8DEF]">
                        {s.startTime} – {s.endTime}
                      </td>
                      <td className="px-4 py-2.5 text-[#263247]">
                        {s.className} - {s.divisionName}
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-[#263247]">
                        {s.subjectName}
                      </td>
                      <td className="px-4 py-2.5 text-[#64748B]">{s.teacherName}</td>
                      <td className="px-4 py-2.5 text-[#64748B]">{s.roomNumber || '—'}</td>
                      {isAdmin && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleDelete(s.id)}
                            className="text-[#94A3B8] hover:text-[#D64B4B]"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Add Timetable Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="dp-card w-full max-w-md p-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#EDF2FC]">
              <h3 className="font-display text-base font-bold text-[#263247]">
                Add Timetable Entry
              </h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="p-1.5 rounded-xl text-[#94A3B8] hover:text-[#263247]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreate} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">Class *</label>
                  <select
                    value={classId}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setClassId(id);
                      const cls = classes.find((c) => c.id === id);
                      if (cls?.divisions[0]) setDivisionId(cls.divisions[0].id);
                    }}
                    className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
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
                    Division *
                  </label>
                  <select
                    value={divisionId}
                    onChange={(e) => setDivisionId(Number(e.target.value))}
                    className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                  >
                    {(selectedCls?.divisions || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        Division {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Subject *</label>
                <input
                  type="text"
                  required
                  value={subjectName}
                  onChange={(e) => setSubjectName(e.target.value)}
                  placeholder="e.g., Physics"
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">Teacher *</label>
                <select
                  value={teacherId}
                  onChange={(e) => setTeacherId(Number(e.target.value))}
                  className="w-full h-9 px-2.5 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                >
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">Weekday</label>
                  <select
                    value={weekday}
                    onChange={(e) => setWeekday(Number(e.target.value))}
                    className="w-full h-9 px-2 text-xs border border-[#DCE5F5] rounded-xl bg-white"
                  >
                    {WEEKDAYS.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">Start</label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full h-9 px-2 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#263247] mb-1">End</label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full h-9 px-2 text-xs font-mono border border-[#DCE5F5] rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#263247] mb-1">
                  Room Number
                </label>
                <input
                  type="text"
                  value={roomNumber}
                  onChange={(e) => setRoomNumber(e.target.value)}
                  placeholder="e.g., Room 204"
                  className="w-full h-9 px-3 text-sm border border-[#DCE5F5] rounded-xl focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              <div className="pt-3 border-t border-[#EDF2FC] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="h-9 px-3.5 rounded-xl border border-[#DCE5F5] text-xs font-medium text-[#263247]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold disabled:opacity-50"
                >
                  {busy ? 'Saving...' : 'Save Timetable'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
