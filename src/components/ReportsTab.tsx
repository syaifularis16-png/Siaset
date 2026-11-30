import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  HardDriveDownload,
  History,
  LogOut,
  Printer,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { backupApi, googleSheetApi } from '../lib/api';
import {
  buildBackupFromGoogleSheet,
  buildBackupPayload,
  deleteLocalBackupCheckpoint,
  downloadBackupJsonFile,
  listLocalBackupCheckpoints,
  parseBackupJsonFile,
  saveLocalBackupCheckpoint,
} from '../lib/backupRestore';
import {
  buildCodeGsScript,
  buildDatabaseSheetsMap,
  extractSpreadsheetId,
  normalizeSpreadsheetUrl,
  syncSnapshotToGoogleSheet,
} from '../lib/googleSheetSync';
import {
  connectGoogleSheetsAccount,
  disconnectGoogleSheetsAccount,
  getGoogleSheetsSession,
  inspectGoogleSpreadsheet,
  readGoogleSheetTabRows,
  resolveTargetSpreadsheetId,
  subscribeGoogleSheetsAuth,
  type GoogleSpreadsheetInfo,
} from '../lib/googleSheetsApi';
import {
  DEFAULT_BRANDING,
  DEFAULT_GOOGLE_SHEET_ID,
  DEFAULT_GOOGLE_SHEET_SETTINGS,
  todayIsoDate,
  toLocalIsoDate,
  type AppDataSnapshot,
  type BrandingSettings,
  type DatabaseBackupPayload,
  type GoogleSheetSettings,
  type LocalBackupCheckpoint,
  type RestoreBackupMode,
  type RestoreBackupResult,
} from '../types';

interface ReportsTabProps {
  data: AppDataSnapshot;
  branding?: BrandingSettings;
  isAdmin?: boolean;
  sheetSettings?: GoogleSheetSettings;
  onSheetSettingsUpdated?: (next: GoogleSheetSettings) => void;
  onBrandingUpdated?: (next: BrandingSettings) => void;
  onRefresh?: () => Promise<void> | void;
  onNotify?: (msg: string, type?: 'success' | 'error') => void;
}

type ReportsSection = 'reports' | 'backup' | 'google_sheet';
type ReportCategory = 'assets' | 'loans' | 'schedules' | 'maintenances' | 'attendances';

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escape = (val: string | number) => {
    const s = String(val ?? '');
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join(
    '\n'
  );
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function inDateRange(dateStr: string, start: string, end: string): boolean {
  if (!dateStr) return !start && !end;
  if (start && dateStr < start) return false;
  if (end && dateStr > end) return false;
  return true;
}

export const ReportsTab: React.FC<ReportsTabProps> = ({
  data,
  branding = DEFAULT_BRANDING,
  isAdmin = false,
  sheetSettings = DEFAULT_GOOGLE_SHEET_SETTINGS,
  onSheetSettingsUpdated,
  onBrandingUpdated,
  onRefresh,
  onNotify,
}) => {
  const today = todayIsoDate();
  const [activeSection, setActiveSection] = useState<ReportsSection>('reports');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [activeCategory, setActiveCategory] = useState<ReportCategory>('loans');
  const [printOpen, setPrintOpen] = useState(false);

  // Backup & Restore State
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [checkpoints, setCheckpoints] = useState<LocalBackupCheckpoint[]>(() =>
    listLocalBackupCheckpoints()
  );
  const [pendingBackup, setPendingBackup] = useState<DatabaseBackupPayload | null>(null);
  const [restoreMode, setRestoreMode] = useState<RestoreBackupMode>('merge');
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [restoreProgressText, setRestoreProgressText] = useState('');
  const [lastRestoreResult, setLastRestoreResult] = useState<RestoreBackupResult | null>(null);
  const [fetchingSheetBackup, setFetchingSheetBackup] = useState(false);

  // Google Sheet & Code.gs Sync State
  const [sheetUrl, setSheetUrl] = useState(sheetSettings.sheetUrl);
  const [webAppUrl, setWebAppUrl] = useState(sheetSettings.webAppUrl);
  const [autoSync, setAutoSync] = useState(sheetSettings.autoSync);
  const [savingSheet, setSavingSheet] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [showCodeGs, setShowCodeGs] = useState(false);
  const [copiedCodeGs, setCopiedCodeGs] = useState(false);

  // Direct Google Sheets API (Client-Side OAuth) State
  const [gsSession, setGsSession] = useState(() => getGoogleSheetsSession());
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [inspectingSheet, setInspectingSheet] = useState(false);
  const [sheetInfo, setSheetInfo] = useState<GoogleSpreadsheetInfo | null>(null);
  const [selectedPreviewTab, setSelectedPreviewTab] = useState<string>('');
  const [previewRows, setPreviewRows] = useState<string[][]>([]);
  const [loadingPreviewTab, setLoadingPreviewTab] = useState(false);
  const [confirmDirectSyncOpen, setConfirmDirectSyncOpen] = useState(false);
  const [directSyncing, setDirectSyncing] = useState(false);

  useEffect(() => {
    setSheetUrl(sheetSettings.sheetUrl);
    setWebAppUrl(sheetSettings.webAppUrl);
    setAutoSync(sheetSettings.autoSync);
  }, [sheetSettings]);

  useEffect(() => {
    return subscribeGoogleSheetsAuth(() => {
      setGsSession(getGoogleSheetsSession());
    });
  }, []);

  const targetSpreadsheetId = useMemo(() => resolveTargetSpreadsheetId(sheetUrl), [sheetUrl]);
  const resolvedSheetEditUrl = useMemo(
    () => normalizeSpreadsheetUrl(sheetUrl || DEFAULT_GOOGLE_SHEET_ID),
    [sheetUrl]
  );
  const generatedCodeGs = useMemo(() => buildCodeGsScript(resolvedSheetEditUrl), [resolvedSheetEditUrl]);
  const webAppLooksLikeSpreadsheet = /^https:\/\/docs\.google\.com\/spreadsheets\//i.test(
    webAppUrl.trim()
  );

  const databaseTableSummary = useMemo(() => {
    const map = buildDatabaseSheetsMap(data, branding, targetSpreadsheetId);
    return Object.entries(map).map(([name, table]) => ({
      name,
      count: table.rows.length,
    }));
  }, [data, branding, targetSpreadsheetId]);

  const handleSaveSheetSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSheet(true);
    try {
      const normalizedUrl = normalizeSpreadsheetUrl(sheetUrl);
      setSheetUrl(normalizedUrl);
      const saved = await googleSheetApi.update({
        sheetUrl: normalizedUrl,
        webAppUrl: webAppUrl.trim(),
        autoSync,
        lastSyncAt: sheetSettings.lastSyncAt,
      });
      onSheetSettingsUpdated?.(saved);
      onNotify?.('Pengaturan database Google Sheet berhasil disimpan.');
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal menyimpan pengaturan Google Sheet.',
        'error'
      );
    } finally {
      setSavingSheet(false);
    }
  };

  const handleConnectGoogleSheets = async () => {
    setConnectingGoogle(true);
    try {
      const res = await connectGoogleSheetsAccount();
      setGsSession({ connected: true, email: res.email });
      onNotify?.(`Terhubung ke Google Sheets sebagai ${res.email}.`);
      // Safe read-only metadata inspection
      setInspectingSheet(true);
      try {
        const info = await inspectGoogleSpreadsheet(sheetUrl);
        setSheetInfo(info);
        if (info.sheets.length > 0) {
          setSelectedPreviewTab(info.sheets[0].title);
        }
      } catch (inspectErr) {
        onNotify?.(
          inspectErr instanceof Error
            ? inspectErr.message
            : 'Gagal membaca metadata Google Sheet.',
          'error'
        );
      } finally {
        setInspectingSheet(false);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        onNotify?.('Proses masuk Google dibatalkan.', 'error');
      } else {
        onNotify?.(
          err instanceof Error ? err.message : 'Gagal menghubungkan akun Google.',
          'error'
        );
      }
    } finally {
      setConnectingGoogle(false);
    }
  };

  const handleDisconnectGoogleSheets = async () => {
    await disconnectGoogleSheetsAccount();
    setSheetInfo(null);
    setPreviewRows([]);
    setSelectedPreviewTab('');
    onNotify?.('Koneksi akun Google Sheets diputuskan.');
  };

  const handleInspectSpreadsheet = async (preferredTab?: string) => {
    setInspectingSheet(true);
    try {
      const info = await inspectGoogleSpreadsheet(sheetUrl);
      setSheetInfo(info);
      const tabToLoad =
        preferredTab && info.sheets.some((s) => s.title === preferredTab)
          ? preferredTab
          : info.sheets[0]?.title || '';
      if (tabToLoad) {
        setSelectedPreviewTab(tabToLoad);
        setLoadingPreviewTab(true);
        try {
          const rows = await readGoogleSheetTabRows(info.spreadsheetId, tabToLoad, 15);
          setPreviewRows(rows);
        } finally {
          setLoadingPreviewTab(false);
        }
      }
      onNotify?.(`Berhasil memeriksa Google Sheet "${info.title}" (${info.sheets.length} tab).`);
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal membaca isi Google Sheet.',
        'error'
      );
    } finally {
      setInspectingSheet(false);
    }
  };

  const handlePreviewTabClick = async (tabTitle: string) => {
    setSelectedPreviewTab(tabTitle);
    setLoadingPreviewTab(true);
    try {
      const rows = await readGoogleSheetTabRows(targetSpreadsheetId, tabTitle, 15);
      setPreviewRows(rows);
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : `Gagal memuat isi tab ${tabTitle}.`,
        'error'
      );
    } finally {
      setLoadingPreviewTab(false);
    }
  };

  const handleConfirmDirectDatabaseSync = async () => {
    setDirectSyncing(true);
    try {
      const { syncDatabaseToGoogleSheetApi } = await import('../lib/googleSheetsApi');
      const result = await syncDatabaseToGoogleSheetApi(sheetUrl, data, branding);
      const normalizedUrl = normalizeSpreadsheetUrl(result.spreadsheetUrl || result.spreadsheetId);
      setSheetUrl(normalizedUrl);
      const saved = await googleSheetApi.update({
        sheetUrl: normalizedUrl,
        webAppUrl: webAppUrl.trim(),
        autoSync,
        lastSyncAt: result.syncedAt,
      });
      onSheetSettingsUpdated?.(saved);
      setConfirmDirectSyncOpen(false);
      onNotify?.(
        `Database lengkap (${result.tabNames.length} tab) berhasil dibuat & disinkronkan ke Google Sheet "${result.title}".`
      );
      await handleInspectSpreadsheet('Ringkasan');
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal menulis database ke Google Sheet.',
        'error'
      );
    } finally {
      setDirectSyncing(false);
    }
  };

  const handleSyncNow = async () => {
    const targetWebAppUrl = webAppUrl.trim();
    if (!targetWebAppUrl) {
      onNotify?.('Tempelkan URL Web App Code.gs (/exec) terlebih dahulu.', 'error');
      return;
    }
    setSyncingSheet(true);
    try {
      const result = await syncSnapshotToGoogleSheet(
        targetWebAppUrl,
        data,
        branding,
        targetSpreadsheetId
      );
      const resolvedSheetUrl = normalizeSpreadsheetUrl(
        extractSpreadsheetId(sheetUrl) ? sheetUrl : result.sheetUrl || DEFAULT_GOOGLE_SHEET_ID
      );
      setSheetUrl(resolvedSheetUrl);
      const saved = await googleSheetApi.update({
        sheetUrl: resolvedSheetUrl,
        webAppUrl: targetWebAppUrl,
        autoSync,
        lastSyncAt: result.syncedAt,
      });
      onSheetSettingsUpdated?.(saved);
      onNotify?.(
        `Semua data (${data.users.length} user, ${data.assets.length} aset, ${data.loans.length} peminjaman, ${data.schedules.length} jadwal, ${data.maintenances.length} perawatan, ${data.attendances.length} absensi) tersinkron ke Google Sheet.`
      );
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal menyinkronkan data ke Google Sheet.',
        'error'
      );
    } finally {
      setSyncingSheet(false);
    }
  };

  const handleCopyCodeGs = async () => {
    try {
      await navigator.clipboard.writeText(generatedCodeGs);
      setCopiedCodeGs(true);
      onNotify?.('Kode Code.gs berhasil disalin.');
      setTimeout(() => setCopiedCodeGs(false), 2500);
    } catch {
      onNotify?.('Gagal menyalin otomatis. Silakan blok dan salin kode secara manual.', 'error');
    }
  };

  const handleDownloadCodeGs = () => {
    const blob = new Blob([generatedCodeGs], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Code.gs';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify?.('File Code.gs berhasil diunduh.');
  };

  // Backup & Restore Handlers
  const handleDownloadJsonBackup = () => {
    const payload = buildBackupPayload(data, branding, sheetSettings, {
      source: 'app-snapshot',
      note: 'Backup manual dari menu Laporan',
    });
    const filename = downloadBackupJsonFile(payload);
    onNotify?.(`File backup "${filename}" berhasil diunduh.`);
  };

  const handleSaveCheckpoint = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = buildBackupPayload(data, branding, sheetSettings, {
        source: 'checkpoint',
        note: checkpointLabel.trim(),
      });
      const updated = saveLocalBackupCheckpoint(payload, checkpointLabel);
      setCheckpoints(updated);
      setCheckpointLabel('');
      onNotify?.('Titik pemulihan backup berhasil disimpan di menu Laporan.');
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal menyimpan titik pemulihan backup.',
        'error'
      );
    }
  };

  const handleDeleteCheckpoint = (id: string) => {
    const updated = deleteLocalBackupCheckpoint(id);
    setCheckpoints(updated);
    onNotify?.('Riwayat backup dihapus.');
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBackupJsonFile(text);
      setPendingBackup(parsed);
      setLastRestoreResult(null);
      onNotify?.(`File backup "${file.name}" siap dipulihkan.`);
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal membaca file backup JSON.',
        'error'
      );
    }
  };

  const handlePullBackupFromGoogleSheet = async () => {
    setFetchingSheetBackup(true);
    try {
      const payload = await buildBackupFromGoogleSheet(sheetUrl);
      setPendingBackup(payload);
      setLastRestoreResult(null);
      onNotify?.(
        `Berhasil mengambil data backup dari Google Sheet (${payload.data.assets.length} aset, ${payload.data.loans.length} peminjaman, ${payload.data.schedules.length} jadwal).`
      );
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal mengambil backup dari Google Sheet.',
        'error'
      );
    } finally {
      setFetchingSheetBackup(false);
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!pendingBackup) return;
    setRestoringBackup(true);
    setRestoreProgressText('Memulai proses restore database...');
    try {
      const res = await backupApi.restore(pendingBackup, restoreMode, (msg) =>
        setRestoreProgressText(msg)
      );
      setLastRestoreResult(res);
      setConfirmRestoreOpen(false);
      if (pendingBackup.branding?.appName && pendingBackup.branding?.schoolName) {
        onBrandingUpdated?.({
          appName: pendingBackup.branding.appName,
          appSubtitle: pendingBackup.branding.appSubtitle || branding.appSubtitle,
          schoolName: pendingBackup.branding.schoolName,
          logoDataUrl: pendingBackup.branding.logoDataUrl || '',
        });
      }
      if (pendingBackup.googleSheetSettings) {
        onSheetSettingsUpdated?.(pendingBackup.googleSheetSettings);
      }
      await onRefresh?.();
      onNotify?.(
        `Restore selesai: ${res.users} user, ${res.assets} aset, ${res.loans} peminjaman, ${res.schedules} jadwal, ${res.maintenances} pemeliharaan, ${res.attendances} absensi.`
      );
    } catch (err) {
      onNotify?.(
        err instanceof Error ? err.message : 'Gagal memulihkan database dari backup.',
        'error'
      );
    } finally {
      setRestoringBackup(false);
      setRestoreProgressText('');
    }
  };

  const applyPreset = (preset: 'ALL' | 'TODAY' | 'WEEK' | 'MONTH') => {
    if (preset === 'ALL') {
      setStartDate('');
      setEndDate('');
      return;
    }
    if (preset === 'TODAY') {
      setStartDate(today);
      setEndDate(today);
      return;
    }
    if (preset === 'WEEK') {
      const d = new Date();
      d.setDate(d.getDate() - 6);
      setStartDate(toLocalIsoDate(d));
      setEndDate(today);
      return;
    }
    setStartDate(`${today.slice(0, 7)}-01`);
    setEndDate(today);
  };

  const filteredData = useMemo(() => {
    return {
      assets: data.assets,
      loans: data.loans.filter((l) => inDateRange(l.borrowDate, startDate, endDate)),
      schedules: data.schedules.filter((s) => inDateRange(s.date, startDate, endDate)),
      maintenances: data.maintenances.filter((m) =>
        inDateRange(m.maintenanceDate, startDate, endDate)
      ),
      attendances: data.attendances.filter((a) => inDateRange(a.date, startDate, endDate)),
    };
  }, [data, startDate, endDate]);

  const goodAssets = filteredData.assets.filter((a) => a.condition === 'Baik').length;
  const needCare = filteredData.assets.filter((a) => a.condition === 'Perlu perawatan').length;
  const broken = filteredData.assets.filter((a) => a.condition === 'Rusak').length;

  const reportDefinitions = useMemo(
    () => [
      {
        key: 'assets' as const,
        title: 'Laporan Inventaris Aset',
        desc: `${filteredData.assets.length} perangkat terdaftar (${goodAssets} baik, ${needCare} perlu perawatan, ${broken} rusak).`,
        headers: [
          'Kode',
          'Nama Aset',
          'Kategori',
          'Merek',
          'Kondisi',
          'Lokasi',
          'Sumber Dana',
          'Tahun',
        ],
        rows: filteredData.assets.map((a) => [
          a.code,
          a.name,
          a.category,
          a.brand,
          a.condition,
          a.location,
          a.fundingSource || '-',
          a.procurementYear,
        ]),
        filename: 'laporan-inventaris.csv',
      },
      {
        key: 'loans' as const,
        title: 'Laporan Peminjaman Perangkat',
        desc: `${filteredData.loans.length} transaksi peminjaman pada periode terpilih.`,
        headers: [
          'Kode Aset',
          'Nama Aset',
          'Peminjam',
          'Peran',
          'Unit',
          'Pinjam',
          'Kembali',
          'Jam ke-',
          'Waktu',
          'Status',
          'Keperluan',
        ],
        rows: filteredData.loans.map((l) => [
          l.assetCode,
          l.assetName,
          l.borrowerName,
          l.borrowerRole,
          l.unit,
          l.borrowDate,
          l.returnDate,
          l.lessonPeriod || '-',
          l.borrowTime && l.returnTime ? `${l.borrowTime} - ${l.returnTime}` : '-',
          l.status,
          l.purpose,
        ]),
        filename: 'laporan-peminjaman.csv',
      },
      {
        key: 'schedules' as const,
        title: 'Laporan Peminjaman Aula & Multimedia',
        desc: `${filteredData.schedules.length} jadwal peminjaman Aula & Multimedia pada periode terpilih.`,
        headers: [
          'Ruangan',
          'Tanggal',
          'Jam',
          'Kegiatan',
          'Jenis & Peserta',
          'Perlengkapan',
          'Penanggung Jawab',
          'Unit',
          'Status',
          'Catatan Admin',
        ],
        rows: filteredData.schedules.map((s) => [
          s.venue,
          s.endDate && s.endDate > s.date ? `${s.date} s/d ${s.endDate}` : s.date,
          `${s.startTime} - ${s.endTime}`,
          s.activity,
          `${s.setupType || '-'}${s.participantCount > 0 ? ` (${s.participantCount} org)` : ''}`,
          s.equipmentNeeds || '-',
          `${s.requesterName} (${s.requesterRole})`,
          s.unit,
          s.status,
          s.adminNotes || '-',
        ]),
        filename: 'laporan-peminjaman-aula-multimedia.csv',
      },
      {
        key: 'maintenances' as const,
        title: 'Laporan Maintenance & Perbaikan',
        desc: `${filteredData.maintenances.length} catatan perawatan pada periode terpilih.`,
        headers: [
          'Tanggal',
          'Kode Aset',
          'Nama Aset',
          'Keluhan',
          'Tindakan',
          'Teknisi',
          'Status',
          'Kondisi Hasil',
        ],
        rows: filteredData.maintenances.map((m) => [
          m.maintenanceDate,
          m.assetCode,
          m.assetName,
          m.issue,
          m.actionTaken || '-',
          m.technicianName,
          m.status,
          m.resultingCondition,
        ]),
        filename: 'laporan-maintenance.csv',
      },
      {
        key: 'attendances' as const,
        title: 'Laporan Absensi Pengunjung Lab',
        desc: `${filteredData.attendances.length} kunjungan tercatat pada periode terpilih.`,
        headers: [
          'Tanggal',
          'Masuk',
          'Keluar',
          'Nama',
          'Peran',
          'Unit',
          'Kegiatan',
          'PC / Meja',
        ],
        rows: filteredData.attendances.map((a) => [
          a.date,
          a.checkInTime,
          a.checkOutTime || '-',
          a.visitorName,
          a.visitorRole,
          a.unit,
          a.activity,
          a.workstation || '-',
        ]),
        filename: 'laporan-absensi.csv',
      },
    ],
    [filteredData, goodAssets, needCare, broken]
  );

  const selectedReport =
    reportDefinitions.find((r) => r.key === activeCategory) ?? reportDefinitions[0];

  const periodLabel =
    startDate || endDate
      ? `${startDate || 'Awal'} s.d. ${endDate || 'Sekarang'}`
      : 'Semua Periode';

  const effectiveSection: ReportsSection = isAdmin ? activeSection : 'reports';

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Laporan & Rekapitulasi</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            {isAdmin
              ? 'Kelola laporan, backup & restore data aplikasi, serta sinkronisasi database Google Sheet.'
              : 'Filter berdasarkan rentang tanggal, tinjau pratinjau data, unduh CSV, atau cetak berita acara resmi.'}
          </p>
        </div>
        {effectiveSection === 'reports' && (
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() =>
                downloadCsv(selectedReport.filename, selectedReport.headers, selectedReport.rows)
              }
              className="px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4 text-blue-600" />
              Unduh CSV Terpilih
            </button>
            <button
              type="button"
              onClick={() => setPrintOpen(true)}
              className="px-4 py-2.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Printer className="w-4 h-4" />
              Cetak Laporan Resmi
            </button>
          </div>
        )}
      </div>

      {isAdmin && (
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-200/70 rounded-xl w-fit max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveSection('reports')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              effectiveSection === 'reports'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Printer className="w-3.5 h-3.5" />
            Laporan &amp; Ekspor
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('backup')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              effectiveSection === 'backup'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ArchiveRestore className="w-3.5 h-3.5 text-blue-600" />
            Backup &amp; Restore
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('google_sheet')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              effectiveSection === 'google_sheet'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            Database Google Sheet
          </button>
        </div>
      )}

      {effectiveSection === 'reports' && (
        <>
          {/* Date Range Filter */}
          <div className="bg-white rounded-2xl border border-slate-200/90 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Dari Tanggal
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Sampai Tanggal
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit">
              {[
                { key: 'ALL', label: 'Semua' },
                { key: 'TODAY', label: 'Hari Ini' },
                { key: 'WEEK', label: '7 Hari' },
                { key: 'MONTH', label: 'Bulan Ini' },
              ].map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => applyPreset(p.key as 'ALL' | 'TODAY' | 'WEEK' | 'MONTH')}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg text-slate-700 hover:bg-white hover:shadow-xs transition-all cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Category Switcher */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/60 rounded-xl w-fit max-w-full overflow-x-auto">
            {reportDefinitions.map((rep) => (
              <button
                key={rep.key}
                type="button"
                onClick={() => setActiveCategory(rep.key)}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  activeCategory === rep.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {rep.title.replace('Laporan ', '')} ({rep.rows.length})
              </button>
            ))}
          </div>

          {/* Active Report Table Preview */}
          <div className="bg-white rounded-2xl border border-slate-200/90 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-slate-900">{selectedReport.title}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Periode: {periodLabel} · {selectedReport.desc}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  downloadCsv(selectedReport.filename, selectedReport.headers, selectedReport.rows)
                }
                className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
              >
                <Download className="w-3.5 h-3.5" />
                Ekspor CSV
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                  <tr>
                    {selectedReport.headers.map((h) => (
                      <th key={h} className="px-4 py-3 font-semibold whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedReport.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={selectedReport.headers.length}
                        className="px-4 py-10 text-center text-slate-500 text-sm"
                      >
                        Tidak ada data pada rentang tanggal yang dipilih.
                      </td>
                    </tr>
                  ) : (
                    selectedReport.rows.slice(0, 50).map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {selectedReport.rows.length > 50 && (
              <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-100 text-xs text-slate-500">
                Menampilkan 50 baris pertama dari {selectedReport.rows.length} baris. Gunakan Unduh
                CSV atau Cetak Laporan Resmi untuk data lengkap.
              </div>
            )}
          </div>

          {/* Quick Export All List */}
          <div className="bg-white rounded-2xl border border-slate-200/90 divide-y divide-slate-100">
            {reportDefinitions.map((rep) => (
              <div
                key={rep.key}
                className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <h4 className="font-semibold text-sm text-slate-900">{rep.title}</h4>
                  <p className="text-xs text-slate-500 mt-0.5">{rep.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => downloadCsv(rep.filename, rep.headers, rep.rows)}
                  className="px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh CSV ({rep.rows.length})
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Backup & Restore Section (Admin Only) */}
      {isAdmin && effectiveSection === 'backup' && (
        <div className="space-y-5">
          {/* Backup Card */}
          <div className="bg-white rounded-2xl border border-blue-200/90 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                  <HardDriveDownload className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    Backup Seluruh Data Aplikasi
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Simpan salinan lengkap data Users, Inventaris, Peminjaman, Aula &amp;
                    Multimedia, Pemeliharaan, Absensi, dan Pengaturan ke file JSON atau titik
                    pemulihan cepat.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDownloadJsonBackup}
                className="px-4 py-2.5 rounded-xl bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto shrink-0"
              >
                <Download className="w-4 h-4" />
                Unduh File Backup (.JSON)
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                { label: 'Users', count: data.users.length },
                { label: 'Inventaris', count: data.assets.length },
                { label: 'Peminjaman', count: data.loans.length },
                { label: 'Aula & Multimedia', count: data.schedules.length },
                { label: 'Pemeliharaan', count: data.maintenances.length },
                { label: 'Absensi', count: data.attendances.length },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5"
                >
                  <div className="text-[11px] text-slate-500">{stat.label}</div>
                  <div className="text-base font-bold text-slate-900 font-mono mt-0.5">
                    {stat.count}
                  </div>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleSaveCheckpoint}
              className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row gap-2"
            >
              <input
                type="text"
                value={checkpointLabel}
                onChange={(e) => setCheckpointLabel(e.target.value)}
                placeholder="Label titik pemulihan (opsional, mis. Sebelum Tahun Ajaran Baru)"
                className="flex-1 px-3.5 py-2 rounded-xl border border-slate-200 text-xs"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
              >
                <History className="w-3.5 h-3.5" />
                Simpan Titik Pemulihan Cepat
              </button>
            </form>

            {checkpoints.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="text-xs font-semibold text-slate-700">
                  Riwayat Titik Pemulihan Tersimpan ({checkpoints.length}/5)
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                  {checkpoints.map((cp) => (
                    <div
                      key={cp.id}
                      className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {cp.label}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {new Date(cp.createdAt).toLocaleString('id-ID')} · {cp.counts.users} user,{' '}
                          {cp.counts.assets} aset, {cp.counts.loans} peminjaman,{' '}
                          {cp.counts.schedules} jadwal, {cp.counts.maintenances} perawatan,{' '}
                          {cp.counts.attendances} absensi
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => downloadBackupJsonFile(cp.payload, 'si-aset-checkpoint')}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingBackup(cp.payload);
                            setLastRestoreResult(null);
                            onNotify?.(`Titik pemulihan "${cp.label}" dimuat. Silakan cek pratinjau di bawah.`);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Pilih untuk Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCheckpoint(cp.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="Hapus titik pemulihan"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Restore Card */}
          <div className="bg-white rounded-2xl border border-amber-200/90 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
                <ArchiveRestore className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Restore Database (Dari File JSON atau Google Sheet)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Unggah file backup <code>.json</code> atau tarik langsung data yang tersimpan di
                  Google Sheet ID <span className="font-mono font-semibold">{targetSpreadsheetId}</span>{' '}
                  untuk memulihkan database aplikasi.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleBackupFileSelected}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => backupFileInputRef.current?.click()}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-blue-600" />
                Pilih File Backup (.JSON)
              </button>

              {gsSession.connected ? (
                <button
                  type="button"
                  disabled={fetchingSheetBackup}
                  onClick={handlePullBackupFromGoogleSheet}
                  className="px-4 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-60 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  {fetchingSheetBackup
                    ? 'Mengambil Data Google Sheet...'
                    : 'Ambil Backup dari Google Sheet'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={connectingGoogle}
                  onClick={handleConnectGoogleSheets}
                  className="px-4 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-60 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  {connectingGoogle
                    ? 'Menghubungkan Google...'
                    : 'Hubungkan Google untuk Restore dari Sheet'}
                </button>
              )}
            </div>

            {pendingBackup && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-slate-900">
                      Pratinjau Data Siap Restore ({pendingBackup.app})
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Sumber:{' '}
                      {pendingBackup.source === 'google-sheet'
                        ? 'Google Sheet'
                        : pendingBackup.source === 'checkpoint'
                          ? 'Titik Pemulihan Lokal'
                          : 'File Backup JSON'}{' '}
                      · Tanggal Backup: {new Date(pendingBackup.createdAt).toLocaleString('id-ID')}
                      {pendingBackup.note ? ` · ${pendingBackup.note}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingBackup(null)}
                    className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Batal Pilih
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {[
                    { label: 'Users', count: pendingBackup.data.users.length },
                    { label: 'Inventaris', count: pendingBackup.data.assets.length },
                    { label: 'Peminjaman', count: pendingBackup.data.loans.length },
                    { label: 'Aula & Multimedia', count: pendingBackup.data.schedules.length },
                    { label: 'Pemeliharaan', count: pendingBackup.data.maintenances.length },
                    { label: 'Absensi', count: pendingBackup.data.attendances.length },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="bg-white rounded-lg border border-slate-200 px-2.5 py-2"
                    >
                      <div className="text-[11px] text-slate-500">{item.label}</div>
                      <div className="text-sm font-bold font-mono text-slate-900">{item.count}</div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <label
                    className={`rounded-xl border p-3 cursor-pointer transition-colors ${
                      restoreMode === 'merge'
                        ? 'border-blue-500 bg-blue-50/70'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                      <input
                        type="radio"
                        name="restoreMode"
                        checked={restoreMode === 'merge'}
                        onChange={() => setRestoreMode('merge')}
                      />
                      Gabung &amp; Perbarui (Aman)
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Menambahkan data yang hilang dan memperbarui data yang cocok tanpa menghapus
                      data baru lainnya.
                    </p>
                  </label>

                  <label
                    className={`rounded-xl border p-3 cursor-pointer transition-colors ${
                      restoreMode === 'replace'
                        ? 'border-rose-500 bg-rose-50/70'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                      <input
                        type="radio"
                        name="restoreMode"
                        checked={restoreMode === 'replace'}
                        onChange={() => setRestoreMode('replace')}
                      />
                      Pulihkan Penuh (Reset Data Operasional)
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1">
                      Menghapus aset, peminjaman, jadwal, perawatan, dan absensi di luar backup,
                      lalu memulihkan persis sesuai backup (akun pengguna tetap aman).
                    </p>
                  </label>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={restoringBackup}
                    onClick={() => setConfirmRestoreOpen(true)}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Pulihkan Database Sekarang
                  </button>
                </div>
              </div>
            )}

            {lastRestoreResult && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-900 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <Check className="w-4 h-4 text-emerald-700" />
                  Hasil Restore Database
                </div>
                <div>
                  Berhasil dipulihkan: {lastRestoreResult.users} user, {lastRestoreResult.assets}{' '}
                  aset, {lastRestoreResult.loans} peminjaman, {lastRestoreResult.schedules} jadwal,{' '}
                  {lastRestoreResult.maintenances} pemeliharaan, {lastRestoreResult.attendances}{' '}
                  absensi
                  {lastRestoreResult.deleted > 0
                    ? ` · ${lastRestoreResult.deleted} data tambahan dihapus`
                    : ''}
                  {lastRestoreResult.skipped > 0
                    ? ` · ${lastRestoreResult.skipped} baris dilewati`
                    : ''}
                  .
                </div>
                {lastRestoreResult.errors.length > 0 && (
                  <ul className="list-disc pl-4 text-[11px] text-amber-800 space-y-0.5 pt-1">
                    {lastRestoreResult.errors.map((errMsg, idx) => (
                      <li key={idx}>{errMsg}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Google Sheet Database & Code.gs Sync Panel (Admin Only) */}
      {isAdmin && effectiveSection === 'google_sheet' && (
        <div className="bg-white rounded-2xl border border-emerald-200/90 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Database Google Sheet (Semua Tabel Aplikasi)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Menampung seluruh database aplikasi (Users, Undangan_User, Inventaris,
                  Peminjaman, Kunci_Aset, Aula_Multimedia, Pemeliharaan, Absensi, Pengaturan, dan
                  Ringkasan) ke ID Spreadsheet{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {targetSpreadsheetId}
                  </span>
                  .
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowCodeGs((v) => !v)}
              className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto shrink-0"
            >
              <Code2 className="w-4 h-4 text-emerald-700" />
              {showCodeGs ? 'Sembunyikan Code.gs' : 'Opsional: Code.gs'}
            </button>
          </div>

          {/* Direct Google Sheets OAuth Connection Box */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-slate-800 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                  Koneksi Langsung Google Sheets (Tanpa Salin Code.gs)
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  {gsSession.connected
                    ? `Terhubung sebagai ${gsSession.email}. Siap membaca atau membangun semua tab database ke Google Sheet.`
                    : 'Masuk dengan akun Google yang memiliki akses Editor ke Google Sheet tersebut untuk membangun dan menyinkronkan semua tabel database.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!gsSession.connected ? (
                  <button
                    type="button"
                    disabled={connectingGoogle}
                    onClick={handleConnectGoogleSheets}
                    className="inline-flex items-center gap-2.5 px-4 py-2 rounded-lg bg-white border border-[#747775] hover:bg-[#f8f9fa] disabled:opacity-60 text-[#1f1f1f] text-xs font-medium shadow-xs cursor-pointer transition-colors"
                  >
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      className="w-4 h-4 block shrink-0"
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                    <span>{connectingGoogle ? 'Menghubungkan...' : 'Sign in with Google'}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={inspectingSheet}
                      onClick={() => void handleInspectSpreadsheet()}
                      className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {inspectingSheet ? 'Memeriksa...' : 'Cek & Pratinjau Sheet'}
                    </button>
                    <button
                      type="button"
                      disabled={directSyncing}
                      onClick={() => setConfirmDirectSyncOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Database className="w-3.5 h-3.5" />
                      Bangun &amp; Sinkronkan Database
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectGoogleSheets}
                      className="px-2.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                      title="Putuskan koneksi Google Sheets"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Keluar
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Live Spreadsheet Inspector & Preview */}
            {gsSession.connected && sheetInfo && (
              <div className="pt-3 border-t border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-semibold text-slate-800">
                    File: {sheetInfo.title}{' '}
                    <span className="font-mono font-normal text-slate-500">
                      ({sheetInfo.sheets.length} tab)
                    </span>
                  </div>
                  <a
                    href={sheetInfo.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-800 font-semibold"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Buka Spreadsheet
                  </a>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {sheetInfo.sheets.map((tab) => (
                    <button
                      key={tab.sheetId}
                      type="button"
                      onClick={() => void handlePreviewTabClick(tab.title)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
                        selectedPreviewTab === tab.title
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {tab.title}
                    </button>
                  ))}
                </div>

                {selectedPreviewTab && (
                  <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto max-h-56">
                    {loadingPreviewTab ? (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        Memuat isi tab {selectedPreviewTab}...
                      </div>
                    ) : previewRows.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">
                        Tab {selectedPreviewTab} masih kosong.
                      </div>
                    ) : (
                      <table className="w-full text-left text-[11px] border-collapse">
                        <thead>
                          <tr className="bg-slate-100 text-slate-700">
                            {previewRows[0].map((header, idx) => (
                              <th
                                key={idx}
                                className="px-2.5 py-1.5 border-b border-r border-slate-200 font-semibold whitespace-nowrap"
                              >
                                {header}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {previewRows.slice(1).map((row, rIdx) => (
                            <tr key={rIdx} className="even:bg-slate-50">
                              {previewRows[0].map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-2.5 py-1 border-b border-r border-slate-100 text-slate-700 whitespace-nowrap max-w-[220px] truncate"
                                >
                                  {row[cIdx] ?? ''}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <form onSubmit={handleSaveSheetSettings} className="space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Link atau ID Google Sheet Database
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={sheetUrl}
                    onChange={(e) => setSheetUrl(e.target.value)}
                    placeholder={`https://docs.google.com/spreadsheets/d/${DEFAULT_GOOGLE_SHEET_ID}/edit`}
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
                  />
                  <a
                    href={resolvedSheetEditUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Buka Sheet
                  </a>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  URL Web App Code.gs (Opsional untuk Auto-Sync Latar Belakang)
                </label>
                <input
                  type="url"
                  value={webAppUrl}
                  onChange={(e) => setWebAppUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
                />
                {webAppLooksLikeSpreadsheet && (
                  <div className="mt-1.5 p-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Link spreadsheet tidak bisa dipakai di kolom URL Web App. Pasang di kolom Link
                      Google Sheet, lalu gunakan tombol <strong>Sign in with Google</strong> di atas
                      atau deploy Code.gs.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSheetUrl(normalizeSpreadsheetUrl(webAppUrl));
                        setWebAppUrl('');
                      }}
                      className="px-2 py-1 rounded-md bg-amber-100 hover:bg-amber-200 font-semibold text-amber-900 cursor-pointer"
                    >
                      Pindahkan ke Link Sheet
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="space-y-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={(e) => setAutoSync(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Sinkronkan otomatis via Code.gs setiap ada perubahan data di aplikasi
                </label>
                {sheetSettings.lastSyncAt && (
                  <div className="text-[11px] text-slate-400">
                    Sinkronisasi terakhir:{' '}
                    {new Date(sheetSettings.lastSyncAt).toLocaleString('id-ID')}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={savingSheet || webAppLooksLikeSpreadsheet}
                  className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-60 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  {savingSheet ? 'Menyimpan...' : 'Simpan Pengaturan'}
                </button>
                {webAppUrl.trim() && !webAppLooksLikeSpreadsheet && (
                  <button
                    type="button"
                    disabled={syncingSheet}
                    onClick={handleSyncNow}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingSheet ? 'animate-spin' : ''}`} />
                    {syncingSheet ? 'Menyinkronkan...' : 'Sinkron via Code.gs'}
                  </button>
                )}
              </div>
            </div>
          </form>

          {showCodeGs && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-800">
                  Kode Code.gs (Target ID: {targetSpreadsheetId} — Ringkasan + 9 tab database)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadCodeGs}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Unduh Code.gs
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyCodeGs}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedCodeGs ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Tersalin
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Salin Code.gs
                      </>
                    )}
                  </button>
                </div>
              </div>
              <ol className="text-xs text-slate-600 list-decimal pl-4 space-y-0.5">
                <li>
                  Buka Google Sheet Anda → <strong>Ekstensi → Apps Script</strong>. Kode sudah
                  otomatis mengarah ke ID <code>{targetSpreadsheetId}</code>.
                </li>
                <li>
                  Hapus isi lama, tempel kode di bawah ke <strong>Code.gs</strong>, lalu simpan dan
                  jalankan fungsi <code>setupSpreadsheet</code> sekali untuk membentuk semua tab.
                </li>
                <li>
                  Klik <strong>Deploy → New deployment → Web app</strong> (Execute as:{' '}
                  <strong>Me</strong>, Who has access: <strong>Anyone</strong>).
                </li>
                <li>
                  Salin URL Web App (<code>https://script.google.com/macros/s/.../exec</code>) ke
                  kolom <strong>URL Web App Code.gs</strong> di atas jika ingin auto-sync latar
                  belakang.
                </li>
              </ol>
              <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-64 overflow-y-auto">
                {generatedCodeGs}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Explicit Confirmation Dialog for Google Sheet Database Mutation */}
      {confirmDirectSyncOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    Konfirmasi Tulis Database ke Google Sheet
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Pastikan Anda ingin memperbarui seluruh isi spreadsheet target
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={directSyncing}
                onClick={() => setConfirmDirectSyncOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p className="leading-relaxed">
                Tindakan ini akan membuat tab yang belum ada, lalu{' '}
                <strong>menghapus dan menulis ulang</strong> isi dari 10 tab berikut pada Google
                Sheet ID{' '}
                <span className="font-mono font-semibold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
                  {targetSpreadsheetId}
                </span>
                :
              </p>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 grid grid-cols-2 gap-2">
                <div className="col-span-2 text-[11px] font-semibold text-slate-600 flex items-center justify-between border-b border-slate-200 pb-1.5">
                  <span>Tab Ringkasan</span>
                  <span>Formula Live (=COUNTA)</span>
                </div>
                {databaseTableSummary.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-slate-200/80"
                  >
                    <span className="font-medium text-slate-800">{item.name}</span>
                    <span className="font-mono font-bold text-emerald-700">
                      {item.count} baris
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                disabled={directSyncing}
                onClick={() => setConfirmDirectSyncOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={directSyncing}
                onClick={handleConfirmDirectDatabaseSync}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${directSyncing ? 'animate-spin' : ''}`} />
                {directSyncing
                  ? 'Menulis Database...'
                  : 'Konfirmasi & Tulis Database'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Dialog for Database Restore */}
      {confirmRestoreOpen && pendingBackup && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">
                    Konfirmasi Restore Database
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Mode:{' '}
                    {restoreMode === 'replace'
                      ? 'Pulihkan Penuh (Reset Data Operasional)'
                      : 'Gabung & Perbarui (Aman)'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => setConfirmRestoreOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p className="leading-relaxed">
                {restoreMode === 'replace'
                  ? 'Data Inventaris, Peminjaman, Jadwal Aula/Multimedia, Pemeliharaan, dan Absensi di luar file backup akan dihapus terlebih dahulu, lalu digantikan dengan data berikut:'
                  : 'Data berikut akan ditambahkan atau diperbarui ke database Firestore tanpa menghapus data lain yang sudah ada:'}
              </p>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 grid grid-cols-2 gap-2">
                {[
                  { label: 'Users', count: pendingBackup.data.users.length },
                  { label: 'Inventaris', count: pendingBackup.data.assets.length },
                  { label: 'Peminjaman', count: pendingBackup.data.loans.length },
                  { label: 'Aula_Multimedia', count: pendingBackup.data.schedules.length },
                  { label: 'Pemeliharaan', count: pendingBackup.data.maintenances.length },
                  { label: 'Absensi', count: pendingBackup.data.attendances.length },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-slate-200/80"
                  >
                    <span className="font-medium text-slate-800">{row.label}</span>
                    <span className="font-mono font-bold text-blue-700">{row.count} baris</span>
                  </div>
                ))}
              </div>

              {restoreProgressText && (
                <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-blue-800 font-medium">
                  {restoreProgressText}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => setConfirmRestoreOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={restoringBackup}
                onClick={handleConfirmRestoreBackup}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${restoringBackup ? 'animate-spin' : ''}`} />
                {restoringBackup ? 'Memulihkan...' : 'Ya, Jalankan Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Official Print Preview Modal */}
      {printOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-900">Pratinjau Cetak {selectedReport.title}</h3>
              <button
                type="button"
                onClick={() => setPrintOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto bg-slate-50">
              <div data-print-root="true" className="bg-white p-6 rounded-xl text-slate-900 space-y-5">
                {/* Official Letterhead */}
                <div className="flex items-center gap-4 pb-4 border-b-2 border-slate-900">
                  {branding.logoDataUrl && (
                    <img
                      src={branding.logoDataUrl}
                      alt={branding.appName}
                      className="w-16 h-16 object-contain shrink-0"
                    />
                  )}
                  <div>
                    <div className="text-lg font-extrabold uppercase tracking-tight">
                      {branding.appName}
                    </div>
                    <div className="text-xs text-slate-600">{branding.appSubtitle}</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">
                      {branding.schoolName}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                  <div>
                    <h4 className="text-base font-bold uppercase">{selectedReport.title}</h4>
                    <p className="text-xs text-slate-600">
                      Periode: {periodLabel} · Total Data: {selectedReport.rows.length} baris
                    </p>
                  </div>
                  <div className="text-xs text-slate-500 font-mono">Dicetak: {today}</div>
                </div>

                <table className="w-full text-left text-[11px] border-collapse border border-slate-300">
                  <thead>
                    <tr className="bg-slate-100">
                      <th className="border border-slate-300 px-2 py-1.5 font-semibold">No</th>
                      {selectedReport.headers.map((h) => (
                        <th key={h} className="border border-slate-300 px-2 py-1.5 font-semibold">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedReport.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={selectedReport.headers.length + 1}
                          className="border border-slate-300 px-3 py-6 text-center text-slate-500"
                        >
                          Tidak ada data pada periode ini.
                        </td>
                      </tr>
                    ) : (
                      selectedReport.rows.map((row, idx) => (
                        <tr key={idx}>
                          <td className="border border-slate-300 px-2 py-1.5 font-mono">
                            {idx + 1}
                          </td>
                          {row.map((cell, ci) => (
                            <td key={ci} className="border border-slate-300 px-2 py-1.5">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>

                <div className="grid grid-cols-2 gap-8 pt-6 text-center text-xs">
                  <div>
                    <div className="text-slate-600">Mengetahui,</div>
                    <div className="text-slate-600">Waka Sarpras / Kepala Lab</div>
                    <div className="h-16" />
                    <div className="font-semibold underline">( __________________________ )</div>
                  </div>
                  <div>
                    <div className="text-slate-600">Tanggal, {today}</div>
                    <div className="text-slate-600">Administrator / Teknisi Lab</div>
                    <div className="h-16" />
                    <div className="font-semibold underline">( __________________________ )</div>
                  </div>
                </div>
              </div>
            </div>
            <div className="px-5 py-3.5 bg-white border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPrintOpen(false)}
                className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-[#2563eb] hover:bg-[#1d4ed8] text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                Cetak / Simpan PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
