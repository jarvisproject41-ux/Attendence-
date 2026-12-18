/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { Bell, ChevronDown, HelpCircle, Menu, MessageSquare } from 'lucide-react';
import { ActivityLogsView } from './components/ActivityLogsView.tsx';
import { AdminDashboardView } from './components/AdminDashboardView.tsx';
import { AttendanceRegister } from './components/AttendanceRegister.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ClassesView } from './components/ClassesView.tsx';
import { ContinueScanningView } from './components/ContinueScanningView.tsx';
import { GoogleSheetsView } from './components/GoogleSheetsView.tsx';
import { ManageAdminsView } from './components/ManageAdminsView.tsx';
import { MessagesView } from './components/MessagesView.tsx';
import { NotificationsView } from './components/NotificationsView.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { ScheduleView } from './components/ScheduleView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { StudentPortalView } from './components/StudentPortalView.tsx';
import { StudentsView } from './components/StudentsView.tsx';
import { TeacherDashboardView } from './components/TeacherDashboardView.tsx';
import { TeachersView } from './components/TeachersView.tsx';
import { ApiError, apiRequest, setMemorySessionToken } from './lib/api.ts';
import { BrandMark, displayInstituteName, useBranding } from './lib/branding.tsx';
import { firebaseSignOut, initFirebaseAuthListener } from './lib/firebase.ts';
import type {
  AuthUser,
  ClassItem,
  NavTab,
  NotificationItem,
  OrganizationInfo,
  TeacherItem,
} from './types.ts';

function defaultTabForRole(role: AuthUser['role']): NavTab {
  return role === 'student' ? 'attendance' : 'dashboard';
}

export default function App() {
  const { branding, refreshBranding } = useBranding();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [organization, setOrganization] = useState<OrganizationInfo | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeTab, setActiveTab] = useState<NavTab>('attendance');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showHelpMenu, setShowHelpMenu] = useState(false);

  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [teachers, setTeachers] = useState<TeacherItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [messageTargetStudentId, setMessageTargetStudentId] = useState<number | null>(null);

  const [selectedClassId, setSelectedClassId] = useState<number | null>(null);
  const [selectedDivisionId, setSelectedDivisionId] = useState<number | null>(null);
  const [autoOpenScanner, setAutoOpenScanner] = useState(false);

  const refreshUnreadMessages = useCallback(async () => {
    try {
      const res = await apiRequest<{ unreadCount: number }>('/api/messages/unread-count');
      if (typeof res?.unreadCount === 'number') {
        setUnreadMessages(res.unreadCount);
      }
    } catch {
      // ignore transient polling errors
    }
  }, []);

  const loadWorkspaceData = useCallback(async (currentUser: AuthUser) => {
    try {
      const [clsRes, notifRes] = await Promise.all([
        apiRequest<{ classes: ClassItem[] }>('/api/classes'),
        apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>(
          '/api/system/notifications'
        ),
      ]);

      setClasses(clsRes.classes);
      setNotifications(notifRes.notifications);
      setUnreadCount(notifRes.unreadCount);
      void refreshUnreadMessages();

      setSelectedClassId((prevCls) => {
        const matchedCls = clsRes.classes.find((c) => c.id === prevCls) || clsRes.classes[0];
        if (!matchedCls) {
          setSelectedDivisionId(null);
          return null;
        }
        setSelectedDivisionId((prevDiv) => {
          const validDiv = matchedCls.divisions.find((d) => d.id === prevDiv);
          return validDiv ? validDiv.id : matchedCls.divisions[0]?.id || null;
        });
        return matchedCls.id;
      });

      if (currentUser.role !== 'student') {
        const tRes = await apiRequest<{ teachers: TeacherItem[] }>('/api/teachers');
        setTeachers(tRes.teachers);
      } else {
        setTeachers([]);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setMemorySessionToken(null);
        setUser(null);
        setOrganization(null);
        return;
      }
      console.error('Failed to load workspace data:', err);
    }
  }, [refreshUnreadMessages]);

  const restoreSession = useCallback(async (): Promise<AuthUser | null> => {
    try {
      const me = await apiRequest<{ user: AuthUser; organization: OrganizationInfo }>(
        '/api/auth/me'
      );
      setUser(me.user);
      setOrganization(me.organization);
      setActiveTab(defaultTabForRole(me.user.role));
      return me.user;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribeFirebase: (() => void) | undefined;

    (async () => {
      const existingUser = await restoreSession();
      if (!active) return;

      if (existingUser) {
        await loadWorkspaceData(existingUser);
        if (active) setBootstrapping(false);
        return;
      }

      unsubscribeFirebase = initFirebaseAuthListener(
        async (_fbUser, idToken) => {
          if (!active) return;
          try {
            const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/google', {
              method: 'POST',
              body: JSON.stringify({ idToken }),
            });
            if (!active) return;
            setMemorySessionToken(res.token);
            const me = await apiRequest<{ user: AuthUser; organization: OrganizationInfo }>(
              '/api/auth/me'
            );
            if (!active) return;
            setUser(me.user);
            setOrganization(me.organization);
            setActiveTab(defaultTabForRole(me.user.role));
            void refreshBranding();
            await loadWorkspaceData(me.user);
          } catch {
            // ignore silent Google restoration failure
          } finally {
            if (active) setBootstrapping(false);
          }
        },
        () => {
          if (active) setBootstrapping(false);
        }
      );
    })();

    return () => {
      active = false;
      if (unsubscribeFirebase) unsubscribeFirebase();
    };
  }, [restoreSession, loadWorkspaceData, refreshBranding]);

  useEffect(() => {
    if (!user) return;
    const poll = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        void refreshUnreadMessages();
      }
    };
    const timer = window.setInterval(poll, 12000);
    const onVisibility = () => {
      if (!document.hidden) void refreshUnreadMessages();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, refreshUnreadMessages]);

  const handleAuthenticated = async (authedUser: AuthUser) => {
    if (!authedUser || !authedUser.role) return;
    setUser(authedUser);
    setActiveTab(defaultTabForRole(authedUser.role));
    try {
      const me = await apiRequest<{ user: AuthUser; organization: OrganizationInfo }>(
        '/api/auth/me'
      );
      if (me?.user?.role) {
        setUser(me.user);
        setOrganization(me.organization);
        setActiveTab(defaultTabForRole(me.user.role));
        void refreshBranding();
        await loadWorkspaceData(me.user);
        return;
      }
    } catch {
      // fall through to authedUser
    }
    void refreshBranding();
    await loadWorkspaceData(authedUser);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    try {
      await firebaseSignOut();
    } catch {
      // ignore
    }
    setMemorySessionToken(null);
    setUser(null);
    setOrganization(null);
    setClasses([]);
    setTeachers([]);
    setNotifications([]);
    setUnreadCount(0);
    setUnreadMessages(0);
    setMessageTargetStudentId(null);
    setSelectedClassId(null);
    setSelectedDivisionId(null);
    setAutoOpenScanner(false);
    setActiveTab('attendance');
    void refreshBranding();
  };

  const handleMessageStudent = useCallback((studentId: number) => {
    setMessageTargetStudentId(studentId);
    setActiveTab('messages');
  }, []);

  const handleOpenBranding = useCallback(() => {
    setActiveTab('settings');
    window.setTimeout(() => {
      document.getElementById('branding-settings')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 60);
  }, []);

  const handleRefreshWorkspace = useCallback(() => {
    void refreshBranding();
    if (user) {
      loadWorkspaceData(user);
    }
  }, [user, loadWorkspaceData, refreshBranding]);

  const handleOpenAttendanceFor = (
    classId: number,
    divisionId: number,
    openScanner = false
  ) => {
    setSelectedClassId(classId);
    setSelectedDivisionId(divisionId);
    setAutoOpenScanner(openScanner);
    setActiveTab('attendance');
  };

  if (bootstrapping) {
    return (
      <div className="min-h-screen bg-[#F8FAFF] flex items-center justify-center">
        <div className="dp-card px-5 py-3 flex items-center gap-2.5 text-sm text-[#64748B]">
          <BrandMark size="sm" />
          <span className="font-display font-bold text-[#263247]">{branding.websiteName}</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const userInitial = (user.fullName || user.email || 'U').charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-[#F8FAFF] text-[#263247] flex">
      <Sidebar
        user={user}
        activeTab={activeTab}
        unreadNotifications={unreadCount}
        unreadMessages={unreadMessages}
        isOpenMobile={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectTab={setActiveTab}
        onLogout={handleLogout}
      />

      <div className="flex-1 min-w-0 flex flex-col min-h-screen bg-[#F8FAFF]">
        <header className="h-14 px-4 sm:px-6 border-b border-[#E5ECF8] flex items-center justify-between bg-white/95 backdrop-blur-xs sticky top-0 z-30 no-print">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden w-8 h-8 rounded-xl border border-[#DCE5F5] flex items-center justify-center text-[#263247] hover:bg-[#F8FAFF]"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 lg:hidden min-w-0">
              <BrandMark size="sm" />
              <span className="font-display font-bold text-sm text-[#263247] truncate">
                {branding.websiteName}
              </span>
            </div>
            <span className="hidden lg:inline text-xs text-[#64748B] truncate">
              <strong className="font-semibold text-[#263247]">
                {displayInstituteName(organization?.name, branding)}
              </strong>{' '}
              · {organization?.academicYear || ''}
            </span>
          </div>

          <div className="flex items-center gap-2 relative">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowHelpMenu((prev) => !prev)}
                className="h-8 px-3 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] text-xs font-medium text-[#263247] inline-flex items-center gap-1 transition-colors"
              >
                <span>Help</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
              </button>

              {showHelpMenu && (
                <div className="absolute right-0 mt-1.5 w-72 bg-white border border-[#E5ECF8] rounded-2xl shadow-lg p-3.5 z-40">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#263247] mb-2">
                    <HelpCircle className="w-3.5 h-3.5 text-[#5B8DEF]" />
                    <span>Photo Verification Workflow</span>
                  </div>
                  <ol className="text-[11px] text-[#64748B] space-y-1.5 list-decimal pl-4">
                    <li>Select a class and division on the Attendance register.</li>
                    <li>
                      Click <strong className="text-[#263247]">Check people in</strong> and select{' '}
                      <strong className="text-[#263247]">Scan a pass</strong>.
                    </li>
                    <li>Scan a student QR pass and capture a live photograph.</li>
                    <li>
                      Visually compare Registered vs Live Photo side-by-side and manually confirm
                      identity before attendance is saved.
                    </li>
                  </ol>
                  <button
                    type="button"
                    onClick={() => setShowHelpMenu(false)}
                    className="mt-3 w-full h-7 rounded-lg bg-[#F1F5FF] hover:bg-[#E5ECF8] text-[11px] font-semibold text-[#263247]"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setActiveTab('messages')}
              className="relative w-8 h-8 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#263247] transition-colors"
              aria-label={user.role === 'student' ? 'My Messages' : 'Messages'}
              title={user.role === 'student' ? 'My Messages' : 'Messages'}
            >
              <MessageSquare className="w-4 h-4 text-[#5B8DEF]" />
              {unreadMessages > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#5B8DEF] text-white text-[10px] font-bold font-mono flex items-center justify-center shadow-xs tabular-nums">
                  {unreadMessages}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className="relative w-8 h-8 rounded-xl border border-[#DCE5F5] bg-white hover:bg-[#F8FAFF] flex items-center justify-center text-[#263247] transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4 text-[#5B8DEF]" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#F4CE62] text-[#263247] text-[10px] font-bold font-mono flex items-center justify-center shadow-xs">
                  {unreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className="w-8 h-8 rounded-full bg-[#5B8DEF] text-white text-xs font-bold flex items-center justify-center hover:bg-[#4A7CE0] transition-colors shadow-xs"
              title={`${user.fullName} (${
                user.role === 'admin' ? (user.isSuperAdmin ? 'Super Admin' : 'Admin') : user.role
              })`}
            >
              {userInitial}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 bg-[#F8FAFF]">
          {activeTab === 'dashboard' && user.role === 'admin' && (
            <AdminDashboardView
              user={user}
              organization={organization}
              unreadMessages={unreadMessages}
              onOpenMessages={() => setActiveTab('messages')}
              onOpenBranding={handleOpenBranding}
              onOpenAttendance={handleOpenAttendanceFor}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          )}

          {activeTab === 'dashboard' && user.role === 'teacher' && (
            <TeacherDashboardView
              user={user}
              unreadMessages={unreadMessages}
              onOpenMessages={() => setActiveTab('messages')}
              onOpenAttendance={handleOpenAttendanceFor}
              onOpenSchedule={() => setActiveTab('schedule')}
              onOpenReports={() => setActiveTab('reports')}
            />
          )}

          {activeTab === 'attendance' &&
            (user.role === 'student' ? (
              <StudentPortalView
                user={user}
                classes={classes}
                organization={organization}
                unreadMessages={unreadMessages}
                onOpenMessages={() => setActiveTab('messages')}
              />
            ) : (
              <AttendanceRegister
                user={user}
                classes={classes}
                selectedClassId={selectedClassId}
                selectedDivisionId={selectedDivisionId}
                autoOpenScanner={autoOpenScanner}
                onScannerAutoOpened={() => setAutoOpenScanner(false)}
                onSelectClassDivision={(cid, did) => {
                  setSelectedClassId(cid);
                  setSelectedDivisionId(did);
                }}
                onGoToAllClasses={() => setActiveTab('classes')}
                onRefreshClasses={handleRefreshWorkspace}
                onMessageStudent={handleMessageStudent}
              />
            ))}

          {activeTab === 'continue_scanning' && user.role === 'teacher' && (
            <ContinueScanningView
              user={user}
              organization={organization}
              onAttendanceRecorded={handleRefreshWorkspace}
            />
          )}

          {activeTab === 'classes' && user.role !== 'student' && (
            <ClassesView
              user={user}
              classes={classes}
              onRefresh={handleRefreshWorkspace}
              onOpenAttendance={handleOpenAttendanceFor}
            />
          )}

          {activeTab === 'schedule' && (
            <ScheduleView user={user} classes={classes} teachers={teachers} />
          )}

          {activeTab === 'students' && user.role !== 'student' && (
            <StudentsView
              user={user}
              classes={classes}
              onRefreshClasses={handleRefreshWorkspace}
              onMessageStudent={handleMessageStudent}
            />
          )}

          {activeTab === 'teachers' && user.role !== 'student' && (
            <TeachersView
              user={user}
              teachers={teachers}
              classes={classes}
              onRefresh={handleRefreshWorkspace}
              onOpenClassRegister={handleOpenAttendanceFor}
            />
          )}

          {activeTab === 'admins' && user.role === 'admin' && user.isSuperAdmin && (
            <ManageAdminsView user={user} />
          )}

          {activeTab === 'messages' && (
            <MessagesView
              user={user}
              initialStudentId={messageTargetStudentId}
              onInitialStudentHandled={() => setMessageTargetStudentId(null)}
              onUnreadChanged={() => void refreshUnreadMessages()}
            />
          )}

          {activeTab === 'reports' && user.role !== 'student' && (
            <ReportsView classes={classes} teachers={teachers} />
          )}

          {activeTab === 'sheets' && user.role === 'admin' && (
            <GoogleSheetsView classes={classes} onSynced={handleRefreshWorkspace} />
          )}

          {activeTab === 'logs' && user.role !== 'student' && <ActivityLogsView />}

          {activeTab === 'notifications' && (
            <NotificationsView
              notifications={notifications}
              onRefresh={handleRefreshWorkspace}
            />
          )}

          {activeTab === 'settings' && user.role === 'admin' && (
            <SettingsView
              organization={organization}
              onUpdated={(org) => setOrganization(org)}
              onDataChanged={handleRefreshWorkspace}
              onOpenSheets={() => setActiveTab('sheets')}
            />
          )}

          {activeTab === 'profile' && (
            <ProfileView
              user={user}
              organization={organization}
              onUserUpdated={(updated) => setUser(updated)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
