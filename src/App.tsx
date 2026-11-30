import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  LayoutGrid,
  Monitor,
  ArrowLeftRight,
  CalendarDays,
  Wrench,
  User,
  Check,
  FileText,
  UserCog,
  Menu,
  X,
  GraduationCap,
  Shield,
  Pencil,
  ScanBarcode,
  Bell,
  AlertTriangle,
} from 'lucide-react';
import { authApi, formatApiError, googleSheetApi } from './lib/api';
import { auth } from './lib/firebase';
import {
  computeSnapshotSyncSignature,
  extractSpreadsheetId,
  syncSnapshotToGoogleSheet,
} from './lib/googleSheetSync';
import { getUserScheduleConflictNotifications } from './lib/scheduleConflicts';
import {
  getCachedBranding,
  getCachedSession,
  getCachedSnapshot,
  resolveFirebaseSession,
  setCachedSnapshot,
  subscribeFirestoreBranding,
  subscribeFirestoreSnapshot,
} from './lib/firebaseBackend';
import {
  DEFAULT_BRANDING,
  DEFAULT_GOOGLE_SHEET_ID,
  DEFAULT_GOOGLE_SHEET_SETTINGS,
  type AppDataSnapshot,
  type BrandingSettings,
  type GoogleSheetSettings,
  type UserPrivateInfo,
  type UserProfile,
} from './types';
import { AuthScreen } from './components/AuthScreen';
import { OverviewTab } from './components/OverviewTab';

const AssetsTab = lazy(() =>
  import('./components/AssetsTab').then((m) => ({ default: m.AssetsTab }))
);
const LoansTab = lazy(() =>
  import('./components/LoansTab').then((m) => ({ default: m.LoansTab }))
);
const SchedulesTab = lazy(() =>
  import('./components/SchedulesTab').then((m) => ({ default: m.SchedulesTab }))
);
const MaintenancesTab = lazy(() =>
  import('./components/MaintenancesTab').then((m) => ({ default: m.MaintenancesTab }))
);
const AttendancesTab = lazy(() =>
  import('./components/AttendancesTab').then((m) => ({ default: m.AttendancesTab }))
);
const UsersTab = lazy(() =>
  import('./components/UsersTab').then((m) => ({ default: m.UsersTab }))
);
const ReportsTab = lazy(() =>
  import('./components/ReportsTab').then((m) => ({ default: m.ReportsTab }))
);
const ProfileTab = lazy(() =>
  import('./components/ProfileTab').then((m) => ({ default: m.ProfileTab }))
);
const BrandingModal = lazy(() =>
  import('./components/BrandingModal').then((m) => ({ default: m.BrandingModal }))
);
const ReturnsTab = lazy(() =>
  import('./components/ReturnsTab').then((m) => ({ default: m.ReturnsTab }))
);

type TabKey =
  | 'overview'
  | 'assets'
  | 'loans'
  | 'returns'
  | 'schedules'
  | 'maintenances'
  | 'users'
  | 'attendances'
  | 'reports'
  | 'profile';

const EMPTY_SNAPSHOT: AppDataSnapshot = {
  assets: [],
  loans: [],
  assetLocks: [],
  schedules: [],
  maintenances: [],
  attendances: [],
  users: [],
  invites: [],
};

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  teknisi: 'Teknisi',
  guru: 'Guru',
  siswa: 'Siswa',
  pengguna: 'Pengguna',
};

function formatIndonesianDate(date: Date): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toLocaleDateString('id-ID');
  }
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [onboardingUser, setOnboardingUser] = useState<{
    email: string;
    displayName: string;
  } | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [privateInfo, setPrivateInfo] = useState<UserPrivateInfo | null>(null);
  const [data, setData] = useState<AppDataSnapshot>(EMPTY_SNAPSHOT);
  const [branding, setBranding] = useState<BrandingSettings>(
    () => getCachedBranding() ?? DEFAULT_BRANDING
  );
  const [brandingModalOpen, setBrandingModalOpen] = useState(false);
  const [sheetSettings, setSheetSettings] = useState<GoogleSheetSettings>(
    DEFAULT_GOOGLE_SHEET_SETTINGS
  );
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const profileUidRef = useRef<string | null>(null);
  const liveSnapshotActiveRef = useRef(false);
  const notifiedConflictKeysRef = useRef<Set<string>>(new Set());
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const lastSheetSyncSigRef = useRef<string>('');
  profileUidRef.current = profile?.uid ?? null;

  useEffect(() => {
    document.title = `${branding.appName} — ${branding.appSubtitle}`;
  }, [branding]);

  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.type === 'error' ? 5500 : 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  // Real-time branding listener (deferred past StrictMode mount/unmount cycle)
  useEffect(() => {
    let active = true;
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (!active) return;
      unsub = subscribeFirestoreBranding(setBranding);
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      if (unsub) unsub();
    };
  }, []);

  // Auth state observer (hydrates cached session + snapshot immediately while verifying live)
  useEffect(() => {
    let cancelled = false;
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        if (!cancelled) {
          setProfile(null);
          setPrivateInfo(null);
          setOnboardingUser(null);
          setData(EMPTY_SNAPSHOT);
          setBooting(false);
        }
        return;
      }

      if (profileUidRef.current === firebaseUser.uid) {
        if (!cancelled) setBooting(false);
        return;
      }

      const cachedSession = getCachedSession(firebaseUser.uid);
      const cachedSnap = getCachedSnapshot(firebaseUser.uid);
      if (cachedSession && !cancelled) {
        profileUidRef.current = firebaseUser.uid;
        setProfile(cachedSession.profile);
        setPrivateInfo(cachedSession.privateInfo);
        if (cachedSnap) {
          setData(cachedSnap);
        }
        setOnboardingUser(null);
        setAuthNotice(null);
        setBooting(false);
      }

      try {
        const res = await resolveFirebaseSession(firebaseUser);
        if (cancelled) return;
        if (res.status === 'ready') {
          setProfile(res.profile);
          setPrivateInfo(res.privateInfo);
          if (!cachedSnap) {
            const snapFromCache = getCachedSnapshot(firebaseUser.uid);
            if (snapFromCache) setData(snapFromCache);
          }
          setOnboardingUser(null);
          setAuthNotice(null);
          setActiveTab((prev) => {
            if (res.profile.role === 'guru' || res.profile.role === 'siswa') {
              return prev === 'assets' ||
                prev === 'loans' ||
                prev === 'returns' ||
                prev === 'schedules'
                ? prev
                : 'overview';
            }
            return prev;
          });
        } else {
          setProfile(null);
          setPrivateInfo(null);
          setData(EMPTY_SNAPSHOT);
          setOnboardingUser({ email: res.email, displayName: res.displayName });
        }
      } catch (err) {
        if (!cancelled) {
          setProfile(null);
          setPrivateInfo(null);
          setData(EMPTY_SNAPSHOT);
          setOnboardingUser(null);
          if (auth.currentUser) {
            setAuthNotice(formatApiError(err, 'Gagal memverifikasi sesi pengguna.'));
          }
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  // Real-time Firestore data listeners (only when authenticated and profile ready)
  const profileUid = profile?.uid ?? null;
  const profileRole = profile?.role ?? 'pengguna';
  const isAdmin = profile?.role === 'admin';

  useEffect(() => {
    if (!profileUid) {
      liveSnapshotActiveRef.current = false;
      return;
    }
    let active = true;
    let unsub: (() => void) | null = null;
    const timer = setTimeout(() => {
      if (!active) return;
      liveSnapshotActiveRef.current = true;
      unsub = subscribeFirestoreSnapshot(
        profileUid,
        profileRole,
        (updater) => setData(updater),
        (err) => {
          if (!active || !auth.currentUser) return;
          notify(formatApiError(err, 'Gagal menyinkronkan data Cloud Firestore.'), 'error');
        }
      );
    }, 0);
    return () => {
      active = false;
      liveSnapshotActiveRef.current = false;
      clearTimeout(timer);
      if (unsub) unsub();
    };
  }, [profileUid, profileRole, notify]);

  // Persist snapshot asynchronously to local cache for instant next load
  useEffect(() => {
    if (!profileUid) return;
    const timer = setTimeout(() => {
      setCachedSnapshot(profileUid, data);
    }, 350);
    return () => clearTimeout(timer);
  }, [profileUid, data]);

  // Load admin Google Sheet sync settings
  useEffect(() => {
    if (!profileUid || !isAdmin) {
      setSheetSettings(DEFAULT_GOOGLE_SHEET_SETTINGS);
      lastSheetSyncSigRef.current = '';
      return;
    }
    let active = true;
    googleSheetApi
      .get()
      .then((loaded) => {
        if (active) setSheetSettings(loaded);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [profileUid, isAdmin]);

  // Auto-sync all snapshot data to Google Sheet Code.gs Web App when enabled by Admin
  useEffect(() => {
    if (!profileUid || !isAdmin || !sheetSettings.autoSync || !sheetSettings.webAppUrl) return;
    const totalRecords =
      data.users.length +
      data.assets.length +
      data.loans.length +
      data.schedules.length +
      data.maintenances.length +
      data.attendances.length;
    if (totalRecords === 0) return;

    const sig = computeSnapshotSyncSignature(data);
    if (sig === lastSheetSyncSigRef.current) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const targetId = extractSpreadsheetId(sheetSettings.sheetUrl) || DEFAULT_GOOGLE_SHEET_ID;
        const res = await syncSnapshotToGoogleSheet(
          sheetSettings.webAppUrl,
          data,
          branding,
          targetId
        );
        if (cancelled) return;
        lastSheetSyncSigRef.current = sig;
        const resolvedSheetUrl = sheetSettings.sheetUrl || res.sheetUrl || '';
        const saved = await googleSheetApi.update({
          ...sheetSettings,
          sheetUrl: resolvedSheetUrl,
          lastSyncAt: res.syncedAt,
        });
        if (!cancelled) setSheetSettings(saved);
      } catch {
        // Silent in background auto-sync; manual sync shows full error details
      }
    }, 3000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [profileUid, isAdmin, sheetSettings, data, branding]);

  const refreshSnapshot = useCallback(async () => {
    if (!profileUid || liveSnapshotActiveRef.current) return;
    const snapshot = await authApi.fetchSnapshot(profileRole);
    setData(snapshot);
  }, [profileUid, profileRole]);

  const myScheduleConflicts = React.useMemo(
    () => (profileUid ? getUserScheduleConflictNotifications(data.schedules, profileUid) : []),
    [data.schedules, profileUid]
  );

  useEffect(() => {
    notifiedConflictKeysRef.current.clear();
    setNotifOpen(false);
  }, [profileUid]);

  useEffect(() => {
    if (!profileUid || myScheduleConflicts.length === 0) return;
    const newlyDetected = myScheduleConflicts.filter(
      (item) => !notifiedConflictKeysRef.current.has(item.key)
    );
    if (newlyDetected.length === 0) return;
    for (const item of newlyDetected) {
      notifiedConflictKeysRef.current.add(item.key);
    }
    const first = newlyDetected[0];
    const other = first.conflictsWith[0];
    notify(
      `Notif Bentrok Jadwal: Pengajuan Ruang ${first.schedule.venue} (${first.schedule.date} ${first.schedule.startTime}–${first.schedule.endTime}) bentrok dengan "${other.activity}" (${other.startTime}–${other.endTime}).`,
      'error'
    );
  }, [profileUid, myScheduleConflicts, notify]);

  useEffect(() => {
    if (!notifOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (notifContainerRef.current && !notifContainerRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [notifOpen]);

  const handleLogout = async () => {
    profileUidRef.current = null;
    notifiedConflictKeysRef.current.clear();
    setNotifOpen(false);
    setProfile(null);
    setPrivateInfo(null);
    setOnboardingUser(null);
    setData(EMPTY_SNAPSHOT);
    await Promise.resolve();
    try {
      await authApi.logout();
    } catch {
      // Ignore transient signOut errors
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen sipalak-auth-bg text-slate-200 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center text-white animate-pulse">
            <Monitor className="w-5 h-5" />
          </div>
          <p className="text-sm text-slate-300">Memuat {branding.appName}...</p>
        </div>
      </div>
    );
  }

  if (!profile || !privateInfo) {
    return (
      <AuthScreen
        branding={branding}
        initialNotice={authNotice}
        onboardingUser={onboardingUser}
        onAuthenticated={(nextProfile, nextPrivate) => {
          profileUidRef.current = nextProfile.uid;
          const cachedSnap = getCachedSnapshot(nextProfile.uid);
          if (cachedSnap) {
            setData(cachedSnap);
          }
          setProfile(nextProfile);
          setPrivateInfo(nextPrivate);
          setOnboardingUser(null);
          setAuthNotice(null);
          setActiveTab('overview');
        }}
        onCancelOnboarding={() => {
          setOnboardingUser(null);
          setAuthNotice(null);
        }}
      />
    );
  }

  const isGuruOrSiswa = profile.role === 'guru' || profile.role === 'siswa';

  type NavItem = {
    key: TabKey;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    adminOnly?: boolean;
    count?: number;
  };

  const pendingLoansCount = data.loans.filter((l) => l.status === 'Menunggu').length;
  const returnableLoansCount = data.loans.filter(
    (l) =>
      (l.status === 'Dipinjam' || l.status === 'Disetujui') &&
      (isAdmin || l.requesterId === profile.uid)
  ).length;
  const pendingSchedulesCount = data.schedules.filter((s) => s.status === 'Menunggu').length;
  const openMaintenanceCount = data.maintenances.filter((m) => m.status !== 'Selesai').length;
  const activeAttendanceCount = data.attendances.filter((a) => !a.checkOutTime).length;

  const navGroups: { title: string; items: NavItem[] }[] = isGuruOrSiswa
    ? [
        {
          title: 'RINGKASAN',
          items: [{ key: 'overview', label: 'Dashboard', icon: LayoutGrid }],
        },
        {
          title: 'MANAJEMEN LAB',
          items: [
            { key: 'assets', label: 'Inventaris', icon: Monitor },
            {
              key: 'loans',
              label: 'Peminjaman',
              icon: ArrowLeftRight,
              count: pendingLoansCount > 0 ? pendingLoansCount : undefined,
            },
            {
              key: 'returns',
              label: 'Pengembalian',
              icon: ScanBarcode,
              count: returnableLoansCount > 0 ? returnableLoansCount : undefined,
            },
            {
              key: 'schedules',
              label: 'Aula & Multimedia',
              icon: CalendarDays,
              count: pendingSchedulesCount > 0 ? pendingSchedulesCount : undefined,
            },
          ],
        },
      ]
    : [
        {
          title: 'RINGKASAN',
          items: [{ key: 'overview', label: 'Dashboard', icon: LayoutGrid }],
        },
        {
          title: 'MANAJEMEN LAB',
          items: [
            { key: 'assets', label: 'Inventaris', icon: Monitor },
            {
              key: 'loans',
              label: 'Peminjaman',
              icon: ArrowLeftRight,
              count: pendingLoansCount > 0 ? pendingLoansCount : undefined,
            },
            {
              key: 'returns',
              label: 'Pengembalian',
              icon: ScanBarcode,
              count: returnableLoansCount > 0 ? returnableLoansCount : undefined,
            },
            {
              key: 'schedules',
              label: 'Aula & Multimedia',
              icon: CalendarDays,
              count: pendingSchedulesCount > 0 ? pendingSchedulesCount : undefined,
            },
            {
              key: 'maintenances',
              label: 'Maintenance',
              icon: Wrench,
              count: openMaintenanceCount > 0 ? openMaintenanceCount : undefined,
            },
            { key: 'users', label: 'Pengguna', icon: User, adminOnly: true },
          ],
        },
        {
          title: 'ADMINISTRASI',
          items: [
            {
              key: 'attendances',
              label: 'Absensi',
              icon: Check,
              count: activeAttendanceCount > 0 ? activeAttendanceCount : undefined,
            },
            { key: 'reports', label: 'Laporan', icon: FileText },
            { key: 'profile', label: 'Profil Saya', icon: UserCog },
          ],
        },
      ];

  const effectiveTab: TabKey =
    isGuruOrSiswa &&
    activeTab !== 'overview' &&
    activeTab !== 'assets' &&
    activeTab !== 'loans' &&
    activeTab !== 'returns' &&
    activeTab !== 'schedules'
      ? 'overview'
      : activeTab;

  const allItems = navGroups.flatMap((g) => g.items);
  const currentTitle = allItems.find((i) => i.key === effectiveTab)?.label ?? 'Dashboard';

  const selectTab = (key: TabKey) => {
    if (
      isGuruOrSiswa &&
      key !== 'overview' &&
      key !== 'assets' &&
      key !== 'loans' &&
      key !== 'returns' &&
      key !== 'schedules'
    ) {
      setActiveTab('overview');
    } else {
      setActiveTab(key);
    }
    setMobileNavOpen(false);
  };

  const formattedDate = formatIndonesianDate(new Date());
  const roleLabel = ROLE_LABELS[profile.role] ?? profile.role;

  const renderSidebarBody = (onClose?: () => void) => (
    <div className="flex flex-col h-full sipalak-sidebar-bg text-slate-200">
      <div className="px-5 pt-5 pb-4 border-b border-white/10">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {branding.logoDataUrl ? (
              <div className="flex items-start gap-3">
                <img
                  src={branding.logoDataUrl}
                  alt={branding.appName}
                  className="w-12 h-12 rounded-xl object-contain bg-white/95 p-1 shadow-sm shrink-0 mt-0.5"
                />
                <div className="min-w-0">
                  <div className="text-lg font-extrabold italic tracking-tight text-white leading-tight">
                    {branding.appName}
                  </div>
                  <p className="text-[11px] text-slate-300 mt-1 leading-snug">
                    {branding.appSubtitle}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                    {branding.schoolName}
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 mb-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300">
                    <Shield className="w-4 h-4" />
                  </div>
                  <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-300">
                    <GraduationCap className="w-4 h-4" />
                  </div>
                </div>
                <div className="text-xl font-extrabold italic tracking-tight text-white leading-none">
                  {branding.appName}
                </div>
                <p className="text-[11px] text-slate-300 mt-1.5 leading-snug">
                  {branding.appSubtitle}
                </p>
                <p className="text-[11px] text-slate-400 leading-snug">{branding.schoolName}</p>
              </>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setBrandingModalOpen(true)}
                className="mt-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-medium text-slate-200 transition-colors cursor-pointer"
                title="Ubah nama aplikasi, layanan, dan nama sekolah"
              >
                <Pencil className="w-3 h-3" />
                Ubah Identitas
              </button>
            )}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white lg:hidden cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {navGroups.map((group) => {
          const items = group.items.filter((item) => !item.adminOnly || isAdmin);
          if (items.length === 0) return null;
          return (
            <div key={group.title}>
              <div className="px-3 mb-2 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                {group.title}
              </div>
              <div className="space-y-1">
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = effectiveTab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => selectTab(item.key)}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-[#273d5c] text-white'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0 opacity-85" />
                      <span className="flex-1 text-left">{item.label}</span>
                      {item.count !== undefined && (
                        <span className="text-[11px] font-mono tabular-nums text-amber-300">
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
    </div>
  );

  return (
    <div className="min-h-screen sipalak-app-bg text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block lg:w-[250px] shrink-0 border-r border-slate-800/40">
        <div className="sticky top-0 h-screen">{renderSidebarBody()}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/60"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[82vw] z-10 h-full">
            {renderSidebarBody(() => setMobileNavOpen(false))}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white/85 backdrop-blur-md border-b border-slate-200/80 px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
              aria-label="Buka navigasi"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="text-xs text-slate-500 truncate">
                Sistem Informasi / {currentTitle}
              </div>
              <h1 className="text-base sm:text-lg font-bold text-slate-900 leading-tight truncate">
                {currentTitle}
              </h1>
            </div>
          </div>

          <div className="flex flex-col items-end text-right shrink-0">
            <div className="hidden sm:block text-xs text-slate-500">
              <span className="font-medium text-slate-700">
                {profile.unit || 'Lab Komputer Akuntansi'}
              </span>
              <span className="mx-1.5 text-slate-300">·</span>
              <span>{formattedDate}</span>
            </div>
            <div className="flex items-center gap-2.5 mt-0.5">
              <div className="relative" ref={notifContainerRef}>
                <button
                  type="button"
                  onClick={() => setNotifOpen((prev) => !prev)}
                  className={`relative p-1.5 rounded-lg border transition-colors cursor-pointer ${
                    myScheduleConflicts.length > 0
                      ? 'bg-rose-50 border-rose-200 text-rose-600 hover:bg-rose-100'
                      : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                  }`}
                  aria-label="Notifikasi bentrok jadwal"
                  title="Notifikasi Penjadwalan"
                >
                  <Bell className="w-4 h-4" />
                  {myScheduleConflicts.length > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono flex items-center justify-center">
                      {myScheduleConflicts.length}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl border border-slate-200 shadow-xl z-50 overflow-hidden text-left">
                    <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Notifikasi Penjadwalan Anda
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">
                        {myScheduleConflicts.length} bentrok
                      </span>
                    </div>
                    {myScheduleConflicts.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        Tidak ada pengajuan jadwal Anda yang bentrok waktu.
                      </div>
                    ) : (
                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                        {myScheduleConflicts.map((item) => (
                          <div key={item.key} className="p-3.5 space-y-1.5">
                            <div className="flex items-start gap-2">
                              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-bold text-rose-700">
                                  Bentrok Waktu · Ruang {item.schedule.venue}
                                </div>
                                <div className="text-xs font-semibold text-slate-900 truncate mt-0.5">
                                  {item.schedule.activity}
                                </div>
                                <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                                  {item.schedule.date} · {item.schedule.startTime}–{item.schedule.endTime} ({item.schedule.status})
                                </div>
                                <div className="text-[11px] text-rose-600 mt-1">
                                  Bentrok dengan: {item.conflictsWith[0].activity} ({item.conflictsWith[0].startTime}–{item.conflictsWith[0].endTime}, oleh {item.conflictsWith[0].requesterName})
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="px-4 py-2.5 border-t border-slate-100 bg-slate-50/50 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setNotifOpen(false);
                          selectTab('schedules');
                        }}
                        className="text-xs font-semibold text-[#2563eb] hover:text-[#1d4ed8] cursor-pointer"
                      >
                        Buka Aula & Multimedia
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {isGuruOrSiswa ? (
                <span className="text-xs text-slate-600 truncate max-w-[140px] sm:max-w-none">
                  {profile.displayName} · {roleLabel}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => selectTab('profile')}
                  className="text-xs text-slate-600 hover:text-slate-900 transition-colors cursor-pointer truncate max-w-[140px] sm:max-w-none"
                  title="Buka Profil Saya"
                >
                  {profile.displayName} · {roleLabel}
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                Keluar
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1200px] w-full mx-auto">
          {effectiveTab === 'overview' && (
            <OverviewTab
              data={data}
              profile={profile}
              branding={branding}
              onNavigate={selectTab}
            />
          )}
          <Suspense
            fallback={
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
                Memuat modul...
              </div>
            }
          >
            {effectiveTab === 'assets' && (
              <AssetsTab
                assets={data.assets}
                loans={data.loans}
                assetLocks={data.assetLocks}
                maintenances={data.maintenances}
                branding={branding}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'loans' && (
              <LoansTab
                loans={data.loans}
                assets={data.assets}
                assetLocks={data.assetLocks}
                profile={profile}
                branding={branding}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'returns' && (
              <ReturnsTab
                loans={data.loans}
                assets={data.assets}
                profile={profile}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'schedules' && (
              <SchedulesTab
                schedules={data.schedules}
                profile={profile}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'maintenances' && (
              <MaintenancesTab
                maintenances={data.maintenances}
                assets={data.assets}
                profile={profile}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'attendances' && (
              <AttendancesTab
                attendances={data.attendances}
                profile={profile}
                isAdmin={isAdmin}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'users' && isAdmin && (
              <UsersTab
                users={data.users}
                invites={data.invites}
                currentUserId={profile.uid}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'reports' && (
              <ReportsTab
                data={data}
                branding={branding}
                isAdmin={isAdmin}
                sheetSettings={sheetSettings}
                onSheetSettingsUpdated={(next) => {
                  lastSheetSyncSigRef.current = computeSnapshotSyncSignature(data);
                  setSheetSettings(next);
                }}
                onBrandingUpdated={setBranding}
                onRefresh={refreshSnapshot}
                onNotify={notify}
              />
            )}
            {effectiveTab === 'profile' && (
              <ProfileTab
                profile={profile}
                privateInfo={privateInfo}
                onProfileUpdated={(nextProfile, nextPrivate) => {
                  setProfile(nextProfile);
                  setPrivateInfo(nextPrivate);
                  void refreshSnapshot();
                }}
                onNotify={notify}
              />
            )}
          </Suspense>
        </main>

        <footer className="py-4 px-6 text-center text-xs text-slate-400">
          {branding.appName} · {branding.appSubtitle} · Tersimpan permanen di Cloud Firestore
        </footer>
      </div>

      {brandingModalOpen && (
        <Suspense fallback={null}>
          <BrandingModal
            open={brandingModalOpen}
            branding={branding}
            onClose={() => setBrandingModalOpen(false)}
            onSaved={setBranding}
            onNotify={notify}
          />
        </Suspense>
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50">
          <div
            className={`px-4 py-3 rounded-xl shadow-lg text-sm font-medium border ${
              toast.type === 'error'
                ? 'bg-rose-600 text-white border-rose-500'
                : 'bg-slate-900 text-white border-slate-800'
            }`}
          >
            {toast.message}
          </div>
        </div>
      )}
    </div>
  );
}
