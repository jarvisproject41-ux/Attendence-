import React from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { NotificationItem } from '../types.ts';

interface NotificationsViewProps {
  notifications: NotificationItem[];
  onRefresh: () => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  notifications,
  onRefresh,
}) => {
  const handleMarkRead = async (id: number) => {
    await apiRequest(`/api/system/notifications/${id}/read`, { method: 'PATCH' });
    onRefresh();
  };

  const handleReadAll = async () => {
    await apiRequest('/api/system/notifications/read-all', { method: 'POST' });
    onRefresh();
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#F4CE62]/25 text-[#9F7A14] flex items-center justify-center shrink-0">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">Notifications</h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              In-app alerts for attendance confirmations, QR scan errors, CSV imports, and Google Sheets syncs.
            </p>
          </div>
        </div>
        {notifications.some((n) => !n.isRead) && (
          <button
            type="button"
            onClick={handleReadAll}
            className="h-8.5 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1.5"
          >
            <CheckCheck className="w-3.5 h-3.5 text-[#55BFA5]" />
            <span>Mark all read</span>
          </button>
        )}
      </div>

      <div className="dp-card divide-y divide-[#F1F5FF] overflow-hidden">
        {notifications.length === 0 ? (
          <div className="py-12 text-center">
            <Bell className="w-6 h-6 text-[#94A3B8] mx-auto mb-2" />
            <p className="text-xs text-[#64748B]">No notifications yet.</p>
          </div>
        ) : (
          notifications.map((n) => (
            <div
              key={n.id}
              className={`p-4 flex items-start justify-between gap-3 transition-colors ${
                n.isRead ? 'bg-white' : 'bg-[#5B8DEF]/5'
              }`}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-[#263247]">{n.title}</span>
                  {!n.isRead && (
                    <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-md bg-[#F4CE62]/30 text-[#8A6709]">
                      Unread
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#64748B] mt-1">{n.message}</p>
                <div className="text-[11px] font-mono text-[#94A3B8] mt-1">
                  {new Date(n.createdAt).toLocaleString()}
                </div>
              </div>
              {!n.isRead && (
                <button
                  type="button"
                  onClick={() => handleMarkRead(n.id)}
                  className="text-xs font-medium text-[#5B8DEF] hover:underline shrink-0"
                >
                  Mark read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
