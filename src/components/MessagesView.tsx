import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  History,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Search,
  Send,
  Shield,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type {
  AuthUser,
  BulkMessageGroup,
  BulkPreviewResult,
  InternalMessage,
  MessageClassOption,
  MessageConversation,
  MessageRecipientOption,
  MessageStaffOption,
} from '../types.ts';

interface MessagesViewProps {
  user: AuthUser;
  initialStudentId?: number | null;
  onInitialStudentHandled?: () => void;
  onUnreadChanged?: () => void;
}

type ComposeMode = 'individual' | 'class' | 'all_students';
type ViewTab = 'mine' | 'all' | 'bulk';

function generateClientKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

function formatShortTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) {
    return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return dt.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatFullTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function roleBadgeClasses(role: 'admin' | 'teacher' | 'student'): string {
  if (role === 'admin') return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  if (role === 'teacher') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function roleLabel(role: 'admin' | 'teacher' | 'student'): string {
  if (role === 'admin') return 'Admin';
  if (role === 'teacher') return 'Teacher';
  return 'Student';
}

const AvatarCircle: React.FC<{ name: string; src?: string | null; size?: 'sm' | 'md' }> = ({
  name,
  src,
  size = 'md',
}) => {
  const [failed, setFailed] = useState(false);
  const dim = size === 'sm' ? 'w-8 h-8 text-[11px]' : 'w-10 h-10 text-xs';
  const initials = (name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || '?';

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setFailed(true)}
        className={`${dim} rounded-full object-cover border border-[#E5ECF8] shrink-0 bg-white`}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-full brand-bg-primary-soft brand-text-primary font-semibold flex items-center justify-center shrink-0`}
    >
      {initials}
    </div>
  );
};

export const MessagesView: React.FC<MessagesViewProps> = ({
  user,
  initialStudentId,
  onInitialStudentHandled,
  onUnreadChanged,
}) => {
  const isStaff = user.role === 'admin' || user.role === 'teacher';
  const isAdmin = user.role === 'admin';

  const [activeView, setActiveView] = useState<ViewTab>('mine');
  const [conversations, setConversations] = useState<MessageConversation[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [filterTeacherUserId, setFilterTeacherUserId] = useState('');
  const [filterClassId, setFilterClassId] = useState('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  // Active thread
  const [selectedConvId, setSelectedConvId] = useState<number | null>(null);
  const [selectedConv, setSelectedConv] = useState<MessageConversation | null>(null);
  const [messages, setMessages] = useState<InternalMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const replyRequestKeyRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Bulk history
  const [bulkGroups, setBulkGroups] = useState<BulkMessageGroup[]>([]);
  const [loadingBulk, setLoadingBulk] = useState(false);

  // Picker metadata (classes, divisions, staff)
  const [classOptions, setClassOptions] = useState<MessageClassOption[]>([]);
  const [staffOptions, setStaffOptions] = useState<MessageStaffOption[]>([]);
  const [totalActiveStudents, setTotalActiveStudents] = useState<number>(0);

  // Composer modal state
  const [composerOpen, setComposerOpen] = useState(false);
  const [composeMode, setComposeMode] = useState<ComposeMode>('individual');
  const [recipientSearch, setRecipientSearch] = useState('');
  const [recipientResults, setRecipientResults] = useState<MessageRecipientOption[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState<MessageRecipientOption | null>(null);
  const [composeClassId, setComposeClassId] = useState('');
  const [composeDivisionId, setComposeDivisionId] = useState('');
  const [composeContent, setComposeContent] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerSending, setComposerSending] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<BulkPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirmingBulk, setConfirmingBulk] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    total: number;
    sent: number;
    failed: number;
    skipped: number;
    status: 'sending' | 'completed' | 'partial' | 'failed';
    targetLabel: string;
  } | null>(null);
  const draftKeyRef = useRef<string>(generateClientKey('msg'));

  const resetDraftKey = () => {
    draftKeyRef.current = generateClientKey(composeMode === 'individual' ? 'msg' : 'bulk');
  };

  // Load picker metadata for staff
  const loadRecipients = useCallback(
    async (query = '') => {
      if (!isStaff) return;
      setLoadingRecipients(true);
      try {
        const qs = new URLSearchParams();
        if (query.trim()) qs.set('search', query.trim());
        qs.set('limit', '150');
        const res = await apiRequest<{
          students: MessageRecipientOption[];
          totalActiveStudents: number;
          classes: MessageClassOption[];
          staff: MessageStaffOption[];
        }>(`/api/messages/recipients?${qs.toString()}`);
        setRecipientResults(res.students || []);
        setTotalActiveStudents(Number(res.totalActiveStudents || 0));
        setClassOptions(res.classes || []);
        setStaffOptions(res.staff || []);
      } catch {
        // Ignore transient picker load errors; handled inside composer
      } finally {
        setLoadingRecipients(false);
      }
    },
    [isStaff]
  );

  useEffect(() => {
    if (isStaff) {
      void loadRecipients('');
    }
  }, [isStaff, loadRecipients]);

  // Debounced recipient search inside composer
  useEffect(() => {
    if (!composerOpen || composeMode !== 'individual' || !isStaff) return;
    const timer = setTimeout(() => {
      void loadRecipients(recipientSearch);
    }, 220);
    return () => clearTimeout(timer);
  }, [composerOpen, composeMode, recipientSearch, isStaff, loadRecipients]);

  // Handle opening composer directly for a student from StudentsView or AttendanceRegister
  useEffect(() => {
    if (!initialStudentId || !isStaff) return;
    let cancelled = false;
    (async () => {
      try {
        // Check if an existing own conversation exists for this student
        const existingRes = await apiRequest<{ conversations: MessageConversation[] }>(
          '/api/messages/conversations?scope=mine'
        );
        if (cancelled) return;
        const match = existingRes.conversations.find((c) => c.studentId === initialStudentId);
        if (match) {
          setActiveView('mine');
          setSelectedConvId(match.id);
          setSelectedConv(match);
          onInitialStudentHandled?.();
          return;
        }
        // Otherwise open individual composer pre-selecting the student
        const recRes = await apiRequest<{ students: MessageRecipientOption[] }>(
          '/api/messages/recipients?limit=500'
        );
        if (cancelled) return;
        const target = recRes.students.find((s) => s.id === initialStudentId) || null;
        setComposeMode('individual');
        setSelectedStudent(target);
        setComposeContent('');
        setComposerError(null);
        setConfirmingBulk(false);
        setBulkProgress(null);
        draftKeyRef.current = generateClientKey('msg');
        setComposerOpen(true);
      } finally {
        if (!cancelled) onInitialStudentHandled?.();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialStudentId, isStaff, onInitialStudentHandled]);

  // Fetch conversations
  const loadConversations = useCallback(
    async (silent = false) => {
      if (activeView === 'bulk') return;
      if (!silent) setLoadingList(true);
      setListError(null);
      try {
        const qs = new URLSearchParams();
        qs.set('scope', isAdmin && activeView === 'all' ? 'all' : 'mine');
        if (search.trim()) qs.set('search', search.trim());
        if (isAdmin && activeView === 'all' && filterTeacherUserId) {
          qs.set('teacherUserId', filterTeacherUserId);
        }
        if (isStaff && filterClassId) qs.set('classId', filterClassId);
        if (filterDateFrom) qs.set('dateFrom', filterDateFrom);
        if (filterDateTo) qs.set('dateTo', filterDateTo);

        const res = await apiRequest<{ conversations: MessageConversation[] }>(
          `/api/messages/conversations?${qs.toString()}`
        );
        setConversations(res.conversations || []);
      } catch (err) {
        if (!silent) {
          setListError(err instanceof Error ? err.message : 'Failed to load conversations.');
        }
      } finally {
        if (!silent) setLoadingList(false);
      }
    },
    [
      activeView,
      isAdmin,
      isStaff,
      search,
      filterTeacherUserId,
      filterClassId,
      filterDateFrom,
      filterDateTo,
    ]
  );

  // Fetch bulk history
  const loadBulkHistory = useCallback(async () => {
    if (!isStaff) return;
    setLoadingBulk(true);
    try {
      const res = await apiRequest<{ groups: BulkMessageGroup[] }>('/api/messages/bulk');
      setBulkGroups(res.groups || []);
    } catch {
      // handled silently
    } finally {
      setLoadingBulk(false);
    }
  }, [isStaff]);

  useEffect(() => {
    if (activeView === 'bulk') {
      void loadBulkHistory();
      return;
    }
    const timer = setTimeout(() => {
      void loadConversations(false);
    }, 180);
    return () => clearTimeout(timer);
  }, [activeView, loadConversations, loadBulkHistory]);

  // Fetch messages for selected conversation
  const loadThread = useCallback(
    async (convId: number, silent = false) => {
      if (!silent) {
        setLoadingThread(true);
        setThreadError(null);
      }
      try {
        const qs = new URLSearchParams();
        qs.set('markRead', '1');
        if (filterDateFrom) qs.set('dateFrom', filterDateFrom);
        if (filterDateTo) qs.set('dateTo', filterDateTo);
        const res = await apiRequest<{
          conversation: MessageConversation;
          messages: InternalMessage[];
        }>(`/api/messages/conversations/${convId}/messages?${qs.toString()}`);
        setSelectedConv(res.conversation);
        setMessages(res.messages || []);
        if (res.conversation.isOwnConversation) {
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0 } : c))
          );
          onUnreadChanged?.();
        }
      } catch (err) {
        if (!silent) {
          setThreadError(err instanceof Error ? err.message : 'Failed to load messages.');
        }
      } finally {
        if (!silent) setLoadingThread(false);
      }
    },
    [filterDateFrom, filterDateTo, onUnreadChanged]
  );

  useEffect(() => {
    if (selectedConvId) {
      void loadThread(selectedConvId, false);
    } else {
      setSelectedConv(null);
      setMessages([]);
    }
  }, [selectedConvId, loadThread]);

  // Auto-scroll when message count increases
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedConvId]);

  // Efficient polling (pauses when tab is hidden)
  useEffect(() => {
    const listInterval = setInterval(() => {
      if (document.hidden || activeView === 'bulk') return;
      void loadConversations(true);
    }, 10000);
    return () => clearInterval(listInterval);
  }, [activeView, loadConversations]);

  useEffect(() => {
    if (!selectedConvId) return;
    const threadInterval = setInterval(() => {
      if (document.hidden) return;
      void loadThread(selectedConvId, true);
    }, 4500);
    return () => clearInterval(threadInterval);
  }, [selectedConvId, loadThread]);

  // Bulk preview fetch when mode/class/division changes
  useEffect(() => {
    if (!composerOpen || composeMode === 'individual' || !isStaff) {
      setBulkPreview(null);
      return;
    }
    if (composeMode === 'class' && !composeClassId) {
      setBulkPreview(null);
      return;
    }
    let cancelled = false;
    setLoadingPreview(true);
    setConfirmingBulk(false);
    setComposerError(null);
    apiRequest<BulkPreviewResult>('/api/messages/bulk/preview', {
      method: 'POST',
      body: JSON.stringify({
        scopeType: composeMode,
        classId: composeMode === 'class' ? Number(composeClassId) : undefined,
        divisionId:
          composeMode === 'class' && composeDivisionId ? Number(composeDivisionId) : undefined,
      }),
    })
      .then((res) => {
        if (!cancelled) setBulkPreview(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setBulkPreview(null);
          setComposerError(err instanceof Error ? err.message : 'Unable to count recipients.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [composerOpen, composeMode, composeClassId, composeDivisionId, isStaff]);

  const selectedClassDivisions = useMemo(() => {
    const cls = classOptions.find((c) => String(c.id) === composeClassId);
    return cls?.divisions || [];
  }, [classOptions, composeClassId]);

  const openComposer = (mode: ComposeMode = 'individual') => {
    setComposeMode(mode);
    setSelectedStudent(null);
    setRecipientSearch('');
    setComposeClassId('');
    setComposeDivisionId('');
    setComposeContent('');
    setComposerError(null);
    setBulkPreview(null);
    setConfirmingBulk(false);
    setBulkProgress(null);
    draftKeyRef.current = generateClientKey(mode === 'individual' ? 'msg' : 'bulk');
    setComposerOpen(true);
  };

  const handleOpenDirectWithStudent = async (studentId: number, studentName: string) => {
    // Used by Admin when monitoring another teacher's thread
    const existingRes = await apiRequest<{ conversations: MessageConversation[] }>(
      '/api/messages/conversations?scope=mine'
    );
    const match = existingRes.conversations.find((c) => c.studentId === studentId);
    if (match) {
      setActiveView('mine');
      setSelectedConvId(match.id);
      return;
    }
    const found = recipientResults.find((s) => s.id === studentId);
    setComposeMode('individual');
    setSelectedStudent(
      found || {
        id: studentId,
        studentCode: '',
        admissionNumber: '',
        fullName: studentName,
        rollNumber: '',
        classId: 0,
        className: '',
        divisionId: 0,
        divisionName: '',
        hasPhoto: false,
        photoPreview: null,
      }
    );
    setComposeContent('');
    setComposerError(null);
    setConfirmingBulk(false);
    setBulkProgress(null);
    draftKeyRef.current = generateClientKey('msg');
    setComposerOpen(true);
  };

  const handleSendIndividual = async () => {
    if (!selectedStudent) {
      setComposerError('Please select a student.');
      return;
    }
    const trimmed = composeContent.trim();
    if (!trimmed) {
      setComposerError('Please enter a message.');
      return;
    }
    setComposerError(null);
    setComposerSending(true);
    try {
      const res = await apiRequest<{ conversationId: number }>('/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          studentId: selectedStudent.id,
          content: trimmed,
          clientRequestId: draftKeyRef.current,
        }),
      });
      setComposerOpen(false);
      setActiveView('mine');
      await loadConversations(true);
      setSelectedConvId(res.conversationId);
      await loadThread(res.conversationId, false);
      onUnreadChanged?.();
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setComposerSending(false);
    }
  };

  const handleRequestBulkSend = () => {
    setComposerError(null);
    if (!composeContent.trim()) {
      setComposerError('Please enter a message to send.');
      return;
    }
    if (composeMode === 'class' && !composeClassId) {
      setComposerError('Please select a class.');
      return;
    }
    if (!bulkPreview || bulkPreview.totalRecipients === 0) {
      setComposerError('There are no active students in the selected group.');
      return;
    }
    setConfirmingBulk(true);
  };

  const handleConfirmBulkSend = async () => {
    if (!bulkPreview || bulkPreview.totalRecipients === 0) return;
    const trimmed = composeContent.trim();
    if (!trimmed) return;

    setComposerError(null);
    setComposerSending(true);
    setConfirmingBulk(false);
    try {
      const initRes = await apiRequest<{
        duplicate: boolean;
        batchSize: number;
        recipientIds: number[];
        group: BulkMessageGroup;
      }>('/api/messages/bulk/init', {
        method: 'POST',
        body: JSON.stringify({
          scopeType: composeMode,
          classId: composeMode === 'class' ? Number(composeClassId) : undefined,
          divisionId:
            composeMode === 'class' && composeDivisionId ? Number(composeDivisionId) : undefined,
          content: trimmed,
          idempotencyKey: draftKeyRef.current,
        }),
      });

      const batchSize = Math.max(1, initRes.batchSize || 25);
      const ids = initRes.recipientIds || [];
      let totalSkipped = 0;
      let latestGroup = initRes.group;

      setBulkProgress({
        total: latestGroup.totalRecipients,
        sent: latestGroup.sentCount,
        failed: latestGroup.failedCount,
        skipped: 0,
        status: ids.length === 0 ? (latestGroup.status === 'failed' ? 'failed' : latestGroup.status === 'partial' ? 'partial' : 'completed') : 'sending',
        targetLabel: latestGroup.targetLabel,
      });

      for (let i = 0; i < ids.length; i += batchSize) {
        const chunk = ids.slice(i, i + batchSize);
        const isLast = i + batchSize >= ids.length;
        const chunkRes = await apiRequest<{
          sentInChunk: number;
          skippedDuplicates: number;
          failedInChunk: number;
          group: BulkMessageGroup;
        }>(`/api/messages/bulk/${latestGroup.id}/chunk`, {
          method: 'POST',
          body: JSON.stringify({ studentIds: chunk, finalize: isLast }),
        });
        latestGroup = chunkRes.group;
        totalSkipped += chunkRes.skippedDuplicates;
        setBulkProgress({
          total: latestGroup.totalRecipients,
          sent: latestGroup.sentCount,
          failed: latestGroup.failedCount,
          skipped: totalSkipped,
          status:
            latestGroup.status === 'completed' ||
            latestGroup.status === 'partial' ||
            latestGroup.status === 'failed'
              ? latestGroup.status
              : 'sending',
          targetLabel: latestGroup.targetLabel,
        });
      }

      if (latestGroup.status === 'completed' || latestGroup.status === 'partial') {
        draftKeyRef.current = generateClientKey('bulk');
      }
      await loadConversations(true);
      await loadBulkHistory();
      onUnreadChanged?.();
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : 'Bulk message delivery interrupted. Retry safely — duplicates are prevented.'
      );
      setBulkProgress((prev) => (prev ? { ...prev, status: 'failed' } : null));
    } finally {
      setComposerSending(false);
    }
  };

  const handleSendReply = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedConvId || !selectedConv?.isOwnConversation) return;
    const trimmed = replyText.trim();
    if (!trimmed || sendingReply) return;

    if (!replyRequestKeyRef.current) {
      replyRequestKeyRef.current = generateClientKey('rep');
    }
    setSendingReply(true);
    setThreadError(null);
    try {
      const res = await apiRequest<{ message: InternalMessage }>(
        `/api/messages/conversations/${selectedConvId}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({
            content: trimmed,
            clientRequestId: replyRequestKeyRef.current,
          }),
        }
      );
      replyRequestKeyRef.current = null;
      setReplyText('');
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
      void loadConversations(true);
    } catch (err) {
      setThreadError(err instanceof Error ? err.message : 'Failed to send reply.');
    } finally {
      setSendingReply(false);
    }
  };

  const activeFilterCount =
    (filterTeacherUserId ? 1 : 0) +
    (filterClassId ? 1 : 0) +
    (filterDateFrom ? 1 : 0) +
    (filterDateTo ? 1 : 0);

  const progressPercent =
    bulkProgress && bulkProgress.total > 0
      ? Math.min(100, Math.round(((bulkProgress.sent + bulkProgress.failed) / bulkProgress.total) * 100))
      : 0;

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl brand-bg-primary-soft brand-text-primary flex items-center justify-center shrink-0">
            <MessageSquare className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-[#263247]">
              {user.role === 'student' ? 'My Messages' : 'Messages'}
            </h1>
            <p className="text-xs text-[#64748B] mt-0.5">
              {user.role === 'student'
                ? 'Private in-app messages from your administrators and teachers.'
                : isAdmin
                  ? 'Send individual, class-wise, or all-student messages and monitor all conversations.'
                  : 'Message individual students, an entire class, or all active students privately.'}
            </p>
          </div>
        </div>

        {isStaff && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openComposer('individual')}
              className="h-9.5 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors"
            >
              <MessageSquarePlus className="w-4 h-4" />
              <span>New Message</span>
            </button>
          </div>
        )}
      </div>

      {/* Staff View Tabs */}
      {isStaff && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[#E5ECF8] pb-2">
          <button
            type="button"
            onClick={() => {
              setActiveView('mine');
              setSelectedConvId(null);
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
              activeView === 'mine'
                ? 'bg-[#5B8DEF] text-white'
                : 'text-[#526077] hover:bg-white border border-transparent hover:border-[#E5ECF8]'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>My Conversations</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setActiveView('all');
                setSelectedConvId(null);
                setShowFilters(true);
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                activeView === 'all'
                  ? 'bg-[#5B8DEF] text-white'
                  : 'text-[#526077] hover:bg-white border border-transparent hover:border-[#E5ECF8]'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>All Messages</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setActiveView('bulk');
              setSelectedConvId(null);
            }}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
              activeView === 'bulk'
                ? 'bg-[#5B8DEF] text-white'
                : 'text-[#526077] hover:bg-white border border-transparent hover:border-[#E5ECF8]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Bulk History</span>
          </button>
        </div>
      )}

      {/* Bulk History View */}
      {activeView === 'bulk' && isStaff ? (
        <div className="dp-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#EDF2FC] flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-semibold text-[#263247]">
                Class-Wise &amp; All-Student Messages
              </h2>
              <p className="text-[11px] text-[#64748B]">
                Each message is delivered privately to every student&apos;s own conversation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => openComposer('class')}
              className="px-3 py-1.5 rounded-lg bg-[#55BFA5] hover:bg-[#44AD93] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Users className="w-3.5 h-3.5" />
              <span>Send Bulk Message</span>
            </button>
          </div>

          {loadingBulk ? (
            <div className="p-10 text-center text-xs text-[#64748B] flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading bulk history...</span>
            </div>
          ) : bulkGroups.length === 0 ? (
            <div className="p-12 text-center space-y-2">
              <Users className="w-8 h-8 text-[#94A3B8] mx-auto" />
              <div className="text-sm font-semibold text-[#263247]">No bulk messages yet</div>
              <p className="text-xs text-[#64748B]">
                Use &ldquo;New Message&rdquo; to send an announcement to an entire class or all active students.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#EDF2FC]">
              {bulkGroups.map((g) => (
                <div key={g.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 hover:bg-[#FAFBFD]">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[#263247]">{g.targetLabel}</span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                          g.status === 'completed'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : g.status === 'partial'
                              ? 'bg-amber-50 text-amber-700 border-amber-200'
                              : g.status === 'failed'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-blue-50 text-blue-700 border-blue-200'
                        }`}
                      >
                        {g.status === 'completed'
                          ? 'Completed'
                          : g.status === 'partial'
                            ? 'Partial'
                            : g.status === 'failed'
                              ? 'Failed'
                              : 'Sending'}
                      </span>
                      {isAdmin && (
                        <span className="text-[11px] text-[#64748B]">
                          by {g.senderName} ({roleLabel(g.senderRole)})
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#334155] whitespace-pre-wrap break-words line-clamp-3">
                      {g.content}
                    </p>
                    <div className="text-[11px] text-[#64748B]">{formatFullTimestamp(g.createdAt)}</div>
                  </div>
                  <div className="flex items-center gap-3 text-xs shrink-0 font-mono tabular-nums">
                    <div className="px-2.5 py-1.5 rounded-lg bg-[#F8FAFF] border border-[#E5ECF8] text-center">
                      <div className="font-bold text-emerald-700">{g.sentCount}</div>
                      <div className="text-[10px] text-[#64748B] font-sans">Delivered</div>
                    </div>
                    <div className="px-2.5 py-1.5 rounded-lg bg-[#F8FAFF] border border-[#E5ECF8] text-center">
                      <div className="font-bold text-[#263247]">{g.totalRecipients}</div>
                      <div className="text-[10px] text-[#64748B] font-sans">Total</div>
                    </div>
                    {g.failedCount > 0 && (
                      <div className="px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-center">
                        <div className="font-bold text-rose-700">{g.failedCount}</div>
                        <div className="text-[10px] text-rose-600 font-sans">Failed</div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* Main 2-Pane Messaging Workspace */
        <div className="dp-card overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[580px] max-h-[calc(100vh-220px)]">
          {/* Left: Conversation List */}
          <div
            className={`lg:col-span-4 border-r border-[#E5ECF8] flex flex-col min-h-0 bg-white ${
              selectedConvId ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="p-3 border-b border-[#EDF2FC] space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={
                      user.role === 'student'
                        ? 'Search messages or sender...'
                        : activeView === 'all'
                          ? 'Search teacher, student, or text...'
                          : 'Search student, ID, roll, class...'
                    }
                    className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#DCE5F4] bg-[#F8FAFF] text-xs text-[#263247] focus:outline-none focus:bg-white focus:border-[#5B8DEF]"
                  />
                </div>
                {isStaff && (
                  <button
                    type="button"
                    onClick={() => setShowFilters((v) => !v)}
                    className={`relative w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-colors ${
                      showFilters || activeFilterCount > 0
                        ? 'brand-bg-primary-soft border-[#5B8DEF] brand-text-primary'
                        : 'border-[#DCE5F4] text-[#526077] hover:bg-[#F8FAFF]'
                    }`}
                    title="Filter conversations"
                    aria-label="Filter conversations"
                  >
                    <Filter className="w-3.5 h-3.5" />
                    {activeFilterCount > 0 && (
                      <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-[#5B8DEF] text-white text-[10px] font-bold flex items-center justify-center">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>
                )}
              </div>

              {isStaff && showFilters && (
                <div className="p-2.5 rounded-xl bg-[#F8FAFF] border border-[#E5ECF8] space-y-2 text-xs">
                  {isAdmin && activeView === 'all' && (
                    <select
                      value={filterTeacherUserId}
                      onChange={(e) => setFilterTeacherUserId(e.target.value)}
                      className="w-full rounded-lg border border-[#DCE5F4] bg-white px-2.5 py-1.5 text-xs text-[#263247]"
                    >
                      <option value="">All Teachers &amp; Admins</option>
                      {staffOptions.map((st) => (
                        <option key={st.userId} value={String(st.userId)}>
                          {st.fullName} ({roleLabel(st.role)})
                        </option>
                      ))}
                    </select>
                  )}

                  <select
                    value={filterClassId}
                    onChange={(e) => setFilterClassId(e.target.value)}
                    className="w-full rounded-lg border border-[#DCE5F4] bg-white px-2.5 py-1.5 text-xs text-[#263247]"
                  >
                    <option value="">All Classes</option>
                    {classOptions.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </select>

                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="date"
                      value={filterDateFrom}
                      onChange={(e) => setFilterDateFrom(e.target.value)}
                      aria-label="Filter from date"
                      className="w-full rounded-lg border border-[#DCE5F4] bg-white px-2 py-1 text-[11px] text-[#263247]"
                    />
                    <input
                      type="date"
                      value={filterDateTo}
                      onChange={(e) => setFilterDateTo(e.target.value)}
                      aria-label="Filter to date"
                      className="w-full rounded-lg border border-[#DCE5F4] bg-white px-2 py-1 text-[11px] text-[#263247]"
                    />
                  </div>

                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterTeacherUserId('');
                        setFilterClassId('');
                        setFilterDateFrom('');
                        setFilterDateTo('');
                      }}
                      className="text-[11px] font-medium brand-text-primary hover:underline"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5FB]">
              {loadingList ? (
                <div className="p-8 text-center text-xs text-[#64748B] flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading conversations...</span>
                </div>
              ) : listError ? (
                <div className="p-5 text-xs text-rose-600 text-center">{listError}</div>
              ) : conversations.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <MessageSquare className="w-7 h-7 text-[#94A3B8] mx-auto" />
                  <div className="text-xs font-semibold text-[#263247]">No conversations found</div>
                  <p className="text-[11px] text-[#64748B]">
                    {user.role === 'student'
                      ? 'When your teacher or admin sends you a message, it will appear here.'
                      : 'Click "New Message" to start a private conversation with a student.'}
                  </p>
                </div>
              ) : (
                conversations.map((conv) => {
                  const isSelected = conv.id === selectedConvId;
                  const primaryName =
                    user.role === 'student' ? conv.staffName : conv.studentName;
                  const avatarSrc =
                    user.role === 'student' ? null : conv.studentPhotoPreview;

                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => setSelectedConvId(conv.id)}
                      className={`w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors ${
                        isSelected ? 'brand-bg-primary-soft' : 'hover:bg-[#F8FAFF]'
                      }`}
                    >
                      <AvatarCircle name={primaryName} src={avatarSrc} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#263247] truncate">
                            {primaryName}
                          </span>
                          <span className="text-[10px] text-[#64748B] shrink-0 tabular-nums">
                            {formatShortTime(conv.lastMessageAt)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {user.role === 'student' ? (
                            <span
                              className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${roleBadgeClasses(
                                conv.staffRole
                              )}`}
                            >
                              {roleLabel(conv.staffRole)}
                            </span>
                          ) : (
                            <span className="text-[10px] text-[#64748B] truncate">
                              {conv.className}-{conv.divisionName} · Roll {conv.rollNumber}
                            </span>
                          )}
                          {isAdmin && activeView === 'all' && !conv.isOwnConversation && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 truncate max-w-[140px]">
                              {conv.staffName}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 mt-1">
                          <p
                            className={`text-[11px] truncate ${
                              conv.unreadCount > 0
                                ? 'text-[#263247] font-semibold'
                                : 'text-[#64748B]'
                            }`}
                          >
                            {conv.lastMessagePreview || 'No messages yet'}
                          </p>
                          {conv.unreadCount > 0 && (
                            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#5B8DEF] text-white text-[10px] font-bold font-mono flex items-center justify-center shrink-0">
                              {conv.unreadCount}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Chat Thread */}
          <div
            className={`lg:col-span-8 flex flex-col min-h-0 bg-[#FAFBFD] ${
              selectedConvId ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {!selectedConvId ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5">
                <div className="w-12 h-12 rounded-2xl bg-white border border-[#E5ECF8] flex items-center justify-center text-[#5B8DEF]">
                  <MessageSquare className="w-6 h-6" />
                </div>
                <div className="text-sm font-display font-semibold text-[#263247]">
                  Select a conversation
                </div>
                <p className="text-xs text-[#64748B] max-w-xs">
                  Choose a thread from the left to read the full conversation history and send replies.
                </p>
                {isStaff && (
                  <button
                    type="button"
                    onClick={() => openComposer('individual')}
                    className="mt-1 px-3.5 py-2 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Start New Message</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Thread Header */}
                <div className="px-4 py-3 bg-white border-b border-[#E5ECF8] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedConvId(null)}
                      className="lg:hidden w-8 h-8 rounded-lg border border-[#DCE5F4] flex items-center justify-center text-[#263247]"
                      aria-label="Back to conversations"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    {selectedConv && (
                      <>
                        <AvatarCircle
                          name={
                            user.role === 'student'
                              ? selectedConv.staffName
                              : selectedConv.studentName
                          }
                          src={
                            user.role === 'student'
                              ? null
                              : selectedConv.studentPhotoPreview
                          }
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-display font-semibold text-[#263247] truncate">
                              {user.role === 'student'
                                ? selectedConv.staffName
                                : selectedConv.studentName}
                            </span>
                            {user.role === 'student' && (
                              <span
                                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${roleBadgeClasses(
                                  selectedConv.staffRole
                                )}`}
                              >
                                {roleLabel(selectedConv.staffRole)}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#64748B] truncate">
                            {user.role === 'student'
                              ? 'Private conversation'
                              : `${selectedConv.className} — Section ${selectedConv.divisionName} · Roll ${selectedConv.rollNumber} · ${selectedConv.studentCode}`}
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {isAdmin && selectedConv && !selectedConv.isOwnConversation && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200">
                        <Eye className="w-3.5 h-3.5" />
                        <span>
                          Monitoring: {selectedConv.staffName} ({roleLabel(selectedConv.staffRole)})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleOpenDirectWithStudent(
                            selectedConv.studentId,
                            selectedConv.studentName
                          )
                        }
                        className="px-2.5 py-1 rounded-lg bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-[11px] font-semibold"
                      >
                        Message Student Directly
                      </button>
                    </div>
                  )}
                </div>

                {/* Messages Stream */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {loadingThread ? (
                    <div className="py-12 text-center text-xs text-[#64748B] flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Loading conversation...</span>
                    </div>
                  ) : threadError && messages.length === 0 ? (
                    <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 text-center">
                      {threadError}
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="py-12 text-center text-xs text-[#64748B]">
                      No messages in this conversation for the selected filters.
                    </div>
                  ) : (
                    messages.map((msg) => {
                      const alignRight = selectedConv?.isOwnConversation
                        ? msg.isMine
                        : msg.senderRole !== 'student';
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${alignRight ? 'items-end' : 'items-start'}`}
                        >
                          <div className="flex items-center gap-1.5 mb-1 px-1">
                            <span className="text-[11px] font-semibold text-[#334155]">
                              {msg.isMine ? 'You' : msg.senderName}
                            </span>
                            <span
                              className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border ${roleBadgeClasses(
                                msg.senderRole
                              )}`}
                            >
                              {roleLabel(msg.senderRole)}
                            </span>
                            {isStaff && msg.bulkTargetLabel && (
                              <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-[#E8F0FE] text-[#355691]">
                                Bulk: {msg.bulkTargetLabel}
                              </span>
                            )}
                          </div>
                          <div
                            className={`max-w-[82%] sm:max-w-[72%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words shadow-2xs ${
                              alignRight
                                ? 'bg-[#5B8DEF] text-white rounded-br-sm'
                                : 'bg-white border border-[#E5ECF8] text-[#263247] rounded-bl-sm'
                            }`}
                          >
                            {msg.content}
                          </div>
                          <div className="flex items-center gap-1.5 mt-1 px-1 text-[10px] text-[#64748B] tabular-nums">
                            <span>{formatFullTimestamp(msg.createdAt)}</span>
                            {(msg.isMine || isAdmin) && (
                              <span className="inline-flex items-center gap-0.5">
                                {msg.deliveryStatus === 'read' ? (
                                  <>
                                    <CheckCheck className="w-3 h-3 text-[#55BFA5]" />
                                    <span>Read</span>
                                  </>
                                ) : msg.deliveryStatus === 'failed' ? (
                                  <span className="text-rose-600">Failed</span>
                                ) : (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>Delivered</span>
                                  </>
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Reply Bar */}
                {threadError && messages.length > 0 && (
                  <div className="mx-4 mb-2 px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-700">
                    {threadError}
                  </div>
                )}

                {selectedConv?.isOwnConversation ? (
                  <form
                    onSubmit={handleSendReply}
                    className="p-3 bg-white border-t border-[#E5ECF8] flex items-end gap-2"
                  >
                    <textarea
                      rows={1}
                      value={replyText}
                      onChange={(e) => {
                        setReplyText(e.target.value);
                        replyRequestKeyRef.current = null;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendReply();
                        }
                      }}
                      maxLength={2000}
                      placeholder="Write a reply... (Enter to send, Shift+Enter for new line)"
                      className="flex-1 resize-none rounded-xl border border-[#DCE5F4] bg-[#F8FAFF] focus:bg-white px-3.5 py-2.5 text-xs text-[#263247] focus:outline-none focus:border-[#5B8DEF] max-h-32"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !replyText.trim()}
                      className="h-10 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                    >
                      {sendingReply ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>Send</span>
                    </button>
                  </form>
                ) : (
                  <div className="px-4 py-3 bg-[#F3F6FB] border-t border-[#E5ECF8] text-[11px] text-[#526077] flex items-center justify-between gap-2">
                    <span>
                      Monitoring mode is read-only to preserve the teacher&ndash;student conversation identity.
                    </span>
                    {selectedConv && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleOpenDirectWithStudent(
                            selectedConv.studentId,
                            selectedConv.studentName
                          )
                        }
                        className="font-semibold brand-text-primary hover:underline shrink-0"
                      >
                        Message student directly
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Composer Modal (Admin & Teacher) */}
      {composerOpen && isStaff && (
        <div className="fixed inset-0 z-50 bg-[#263247]/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#E5ECF8] shadow-xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#EDF2FC] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MessageSquarePlus className="w-4 h-4 text-[#5B8DEF]" />
                <h2 className="text-sm font-display font-bold text-[#263247]">New Message</h2>
              </div>
              <button
                type="button"
                disabled={composerSending}
                onClick={() => setComposerOpen(false)}
                className="p-1.5 rounded-lg text-[#64748B] hover:bg-[#F8FAFF] disabled:opacity-40"
                aria-label="Close composer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {/* Recipient Mode Selector */}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'individual', label: 'Individual Student', sub: 'One private thread' },
                    { id: 'class', label: 'Entire Class', sub: 'Class & section' },
                    {
                      id: 'all_students',
                      label: 'All Students',
                      sub: `${totalActiveStudents} active`,
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={composerSending || Boolean(bulkProgress)}
                    onClick={() => {
                      setComposeMode(opt.id);
                      setConfirmingBulk(false);
                      setComposerError(null);
                      draftKeyRef.current = generateClientKey(
                        opt.id === 'individual' ? 'msg' : 'bulk'
                      );
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      composeMode === opt.id
                        ? 'brand-bg-primary-soft border-[#5B8DEF] text-[#263247]'
                        : 'border-[#DCE5F4] bg-white hover:bg-[#F8FAFF] text-[#526077]'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="text-[10px] text-[#64748B] mt-0.5">{opt.sub}</div>
                  </button>
                ))}
              </div>

              {/* Individual Picker */}
              {composeMode === 'individual' && (
                <div className="space-y-2">
                  <label className="text-xs font-medium text-[#4C5C74] block">
                    Select Student (search by name, ID, roll number, or class)
                  </label>
                  {selectedStudent ? (
                    <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[#5B8DEF] brand-bg-primary-soft">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <AvatarCircle
                          name={selectedStudent.fullName}
                          src={selectedStudent.photoPreview}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#263247] truncate">
                            {selectedStudent.fullName}
                          </div>
                          {selectedStudent.className && (
                            <div className="text-[10px] text-[#64748B] truncate">
                              {selectedStudent.className}-{selectedStudent.divisionName} · Roll{' '}
                              {selectedStudent.rollNumber} · {selectedStudent.studentCode}
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedStudent(null)}
                        className="text-xs font-medium text-[#4C5C74] hover:text-rose-600 px-2 py-1"
                      >
                        Change
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={recipientSearch}
                          onChange={(e) => setRecipientSearch(e.target.value)}
                          placeholder="Type name, student ID, admission no., roll no., or class..."
                          className="w-full pl-8 pr-3 py-2 rounded-xl border border-[#DCE5F4] text-xs text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
                        />
                      </div>
                      <div className="max-h-44 overflow-y-auto rounded-xl border border-[#E5ECF8] divide-y divide-[#F1F5FB]">
                        {loadingRecipients ? (
                          <div className="p-4 text-center text-xs text-[#64748B]">Searching...</div>
                        ) : recipientResults.length === 0 ? (
                          <div className="p-4 text-center text-xs text-[#64748B]">
                            No active students matched your search.
                          </div>
                        ) : (
                          recipientResults.map((stu) => (
                            <button
                              key={stu.id}
                              type="button"
                              onClick={() => {
                                setSelectedStudent(stu);
                                resetDraftKey();
                              }}
                              className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-[#F8FAFF]"
                            >
                              <AvatarCircle
                                name={stu.fullName}
                                src={stu.photoPreview}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-[#263247] truncate">
                                  {stu.fullName}
                                </div>
                                <div className="text-[10px] text-[#64748B] truncate">
                                  {stu.className}-{stu.divisionName} · Roll {stu.rollNumber} ·{' '}
                                  {stu.studentCode}
                                </div>
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Entire Class Picker */}
              {composeMode === 'class' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[#4C5C74]">Class *</span>
                    <select
                      value={composeClassId}
                      disabled={composerSending || Boolean(bulkProgress)}
                      onChange={(e) => {
                        setComposeClassId(e.target.value);
                        setComposeDivisionId('');
                        resetDraftKey();
                      }}
                      className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3 py-2 text-xs text-[#263247]"
                    >
                      <option value="">Select class...</option>
                      {classOptions.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[#4C5C74]">Section / Division</span>
                    <select
                      value={composeDivisionId}
                      disabled={!composeClassId || composerSending || Boolean(bulkProgress)}
                      onChange={(e) => {
                        setComposeDivisionId(e.target.value);
                        resetDraftKey();
                      }}
                      className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3 py-2 text-xs text-[#263247] disabled:bg-[#F8FAFF]"
                    >
                      <option value="">All Sections</option>
                      {selectedClassDivisions.map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          Section {d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              {/* Bulk Recipient Count Preview */}
              {composeMode !== 'individual' && (
                <div className="rounded-xl border border-[#DCE5F4] bg-[#F8FAFF] p-3 text-xs space-y-1">
                  {loadingPreview ? (
                    <div className="flex items-center gap-2 text-[#64748B]">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Counting active students...</span>
                    </div>
                  ) : bulkPreview ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#263247]">
                          {bulkPreview.targetLabel}
                        </span>
                        <span className="font-mono font-bold px-2 py-0.5 rounded-md bg-white border border-[#DCE5F4] text-[#263247]">
                          {bulkPreview.totalRecipients} active student
                          {bulkPreview.totalRecipients === 1 ? '' : 's'}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        Each student receives this message in their own private conversation. Students cannot see other recipients or replies.
                      </p>
                    </>
                  ) : (
                    <span className="text-[#64748B]">
                      Select a class to preview the total active recipients.
                    </span>
                  )}
                </div>
              )}

              {/* Message Textarea */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[#4C5C74]">Message *</label>
                  <span className="text-[10px] text-[#64748B] font-mono">
                    {composeContent.length} / 2000
                  </span>
                </div>
                <textarea
                  rows={5}
                  value={composeContent}
                  disabled={composerSending || Boolean(bulkProgress)}
                  onChange={(e) => {
                    setComposeContent(e.target.value);
                    setConfirmingBulk(false);
                    resetDraftKey();
                  }}
                  maxLength={2000}
                  placeholder="Write your message here..."
                  className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2.5 text-xs text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
                />
              </div>

              {/* Bulk Confirmation Box (inline, no browser confirm) */}
              {confirmingBulk && bulkPreview && !bulkProgress && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2.5">
                  <div className="flex items-start gap-2 text-xs text-amber-900">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <div>
                      <div className="font-semibold">
                        Confirm sending to {bulkPreview.totalRecipients} active student
                        {bulkPreview.totalRecipients === 1 ? '' : 's'}?
                      </div>
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        Target: <strong>{bulkPreview.targetLabel}</strong>. Messages will be delivered in private 1-to-1 threads in batches of 25.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingBulk(false)}
                      className="px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-medium text-amber-900 hover:bg-amber-100"
                    >
                      Go Back
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmBulkSend()}
                      className="px-3.5 py-1.5 rounded-lg bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Confirm &amp; Send</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Bulk Delivery Progress */}
              {bulkProgress && (
                <div className="rounded-xl border border-[#DCE5F4] bg-[#F8FAFF] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#263247] inline-flex items-center gap-1.5">
                      {bulkProgress.status === 'sending' ? (
                        <Clock className="w-4 h-4 text-[#5B8DEF] animate-pulse" />
                      ) : bulkProgress.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-amber-600" />
                      )}
                      {bulkProgress.status === 'sending'
                        ? `Sending to ${bulkProgress.targetLabel}...`
                        : bulkProgress.status === 'completed'
                          ? 'All messages delivered'
                          : bulkProgress.status === 'partial'
                            ? 'Delivered with some failures'
                            : 'Delivery stopped'}
                    </span>
                    <span className="font-mono font-bold text-[#263247]">{progressPercent}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-[#DCE5F4] overflow-hidden">
                    <progress
                      value={bulkProgress.sent + bulkProgress.failed}
                      max={Math.max(1, bulkProgress.total)}
                      className="w-full h-full accent-[#55BFA5]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#526077] font-mono tabular-nums">
                    <span className="text-emerald-700 font-semibold">
                      Delivered: {bulkProgress.sent}/{bulkProgress.total}
                    </span>
                    {bulkProgress.skipped > 0 && (
                      <span>Duplicates skipped: {bulkProgress.skipped}</span>
                    )}
                    {bulkProgress.failed > 0 && (
                      <span className="text-rose-600 font-semibold">
                        Failed: {bulkProgress.failed}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {composerError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                  {composerError}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-[#EDF2FC] bg-[#FAFBFD] flex items-center justify-end gap-2">
              {bulkProgress && bulkProgress.status !== 'sending' ? (
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="px-4 py-2 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold"
                >
                  Done
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={composerSending}
                    onClick={() => setComposerOpen(false)}
                    className="px-3.5 py-2 rounded-xl border border-[#DCE5F4] bg-white text-xs font-medium text-[#4C5C74] hover:bg-[#F8FAFF] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  {composeMode === 'individual' ? (
                    <button
                      type="button"
                      disabled={composerSending || !selectedStudent || !composeContent.trim()}
                      onClick={() => void handleSendIndividual()}
                      className="px-4 py-2 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      {composerSending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>Send Message</span>
                    </button>
                  ) : (
                    !confirmingBulk && (
                      <button
                        type="button"
                        disabled={
                          composerSending ||
                          loadingPreview ||
                          !composeContent.trim() ||
                          !bulkPreview ||
                          bulkPreview.totalRecipients === 0
                        }
                        onClick={handleRequestBulkSend}
                        className="px-4 py-2 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>
                          Review &amp; Send
                          {bulkPreview ? ` (${bulkPreview.totalRecipients})` : ''}
                        </span>
                      </button>
                    )
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
