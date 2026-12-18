import React from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  CalendarDays,
  CheckSquare,
  FileSpreadsheet,
  FolderKanban,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  ScanLine,
  Settings,
  Shield,
  UserCheck,
  UserCircle,
  X,
} from 'lucide-react';
import { BrandMark, useBranding } from '../lib/branding.tsx';
import type { AuthUser, NavTab } from '../types.ts';

interface SidebarProps {
  user: AuthUser;
  activeTab: NavTab;
  unreadNotifications: number;
  unreadMessages: number;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectTab: (tab: NavTab) => void;
  onLogout: () => void;
}

const ALL_NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  icon: React.FC<{ className?: string }>;
  accent: string;
  roles: Array<'admin' | 'teacher' | 'student'>;
  superAdminOnly?: boolean;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, accent: 'text-[#5B8DEF]', roles: ['admin', 'teacher'] },
  { id: 'attendance', label: 'Attendance', icon: CheckSquare, accent: 'text-[#55BFA5]', roles: ['admin', 'teacher', 'student'] },
  { id: 'continue_scanning', label: 'Continue Scanning', icon: ScanLine, accent: 'text-[#55BFA5]', roles: ['teacher'] },
  { id: 'classes', label: 'All Classes', icon: FolderKanban, accent: 'text-[#A78BFA]', roles: ['admin', 'teacher'] },
  { id: 'schedule', label: 'Class Schedule', icon: CalendarDays, accent: 'text-[#FFB86B]', roles: ['admin', 'teacher', 'student'] },
  { id: 'students', label: 'Students', icon: GraduationCap, accent: 'text-[#5B8DEF]', roles: ['admin', 'teacher'] },
  { id: 'teachers', label: 'Teachers', icon: UserCheck, accent: 'text-[#55BFA5]', roles: ['admin', 'teacher'] },
  { id: 'admins', label: 'Manage Admins', icon: Shield, accent: 'text-[#7C5CE6]', roles: ['admin'], superAdminOnly: true },
  { id: 'messages', label: 'Messages', icon: MessageSquare, accent: 'text-[#5B8DEF]', roles: ['admin', 'teacher', 'student'] },
  { id: 'reports', label: 'Reports', icon: BarChart3, accent: 'text-[#FFB86B]', roles: ['admin', 'teacher'] },
  { id: 'sheets', label: 'Google Sheets', icon: FileSpreadsheet, accent: 'text-[#55BFA5]', roles: ['admin'] },
  { id: 'logs', label: 'Activity Logs', icon: Activity, accent: 'text-[#A78BFA]', roles: ['admin', 'teacher'] },
  { id: 'notifications', label: 'Notifications', icon: Bell, accent: 'text-[#F4CE62]', roles: ['admin', 'teacher', 'student'] },
  { id: 'settings', label: 'Settings', icon: Settings, accent: 'text-[#5B8DEF]', roles: ['admin'] },
  { id: 'profile', label: 'Profile', icon: UserCircle, accent: 'text-[#A78BFA]', roles: ['admin', 'teacher', 'student'] },
];

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  activeTab,
  unreadNotifications,
  unreadMessages,
  isOpenMobile,
  onCloseMobile,
  onSelectTab,
  onLogout,
}) => {
  const { branding } = useBranding();
  const items = ALL_NAV_ITEMS.filter(
    (item) => item.roles.includes(user.role) && (!item.superAdminOnly || Boolean(user.isSuperAdmin))
  );

  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-[#E5ECF8] w-[244px]">
      <div className="h-14 px-4 flex items-center justify-between border-b border-[#EDF2FC] gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark size="md" />
          <span className="font-display font-bold text-base tracking-tight text-[#263247] truncate">
            {branding.websiteName}
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-lg text-[#64748B] hover:bg-[#F8FAFF]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectTab(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13.5px] font-medium transition-all whitespace-nowrap ${
                isActive
                  ? 'brand-bg-primary-soft text-[#263247] font-semibold'
                  : 'text-[#526077] hover:bg-[#F8FAFF] hover:text-[#263247]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className={`w-4 h-4 ${isActive ? 'text-[#5B8DEF]' : item.accent}`} />
                <span>{item.id === 'messages' && user.role === 'student' ? 'My Messages' : item.label}</span>
              </span>
              {item.id === 'messages' && unreadMessages > 0 && (
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-md bg-[#5B8DEF] text-white font-semibold tabular-nums">
                  {unreadMessages}
                </span>
              )}
              {item.id === 'notifications' && unreadNotifications > 0 && (
                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-md bg-[#F4CE62]/30 text-[#7A5B09] font-semibold tabular-nums">
                  {unreadNotifications}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#EDF2FC] bg-[#F8FAFF]/60">
        <div className="px-2 py-1.5 mb-1">
          <div className="text-xs font-semibold text-[#263247] truncate">{user.fullName}</div>
          <div className="text-[11px] text-[#64748B] truncate">
            <span className="capitalize">
              {user.role === 'admin' ? (user.isSuperAdmin ? 'Super Admin' : 'Admin') : user.role}
            </span>{' '}
            · {user.email}
          </div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-[#526077] hover:text-[#D64B4B] hover:bg-red-50/60 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0">{navContent}</aside>
      {isOpenMobile && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#263247]/30 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
};
