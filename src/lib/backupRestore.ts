import {
  ASSET_CATEGORIES,
  ASSET_CONDITIONS,
  DEFAULT_BRANDING,
  DEFAULT_GOOGLE_SHEET_SETTINGS,
  LOAN_STATUSES,
  MAINTENANCE_STATUSES,
  PERSON_ROLES,
  SCHEDULE_STATUSES,
  SCHEDULE_VENUES,
  type AppDataSnapshot,
  type Asset,
  type AssetCategory,
  type AssetCondition,
  type AssetLock,
  type Attendance,
  type BrandingSettings,
  type DatabaseBackupPayload,
  type GoogleSheetSettings,
  type LabSchedule,
  type Loan,
  type LoanStatus,
  type LocalBackupCheckpoint,
  type Maintenance,
  type MaintenanceStatus,
  type PersonRole,
  type ScheduleStatus,
  type ScheduleVenue,
  type SystemRole,
  type UserProfile,
} from '../types';
import {
  inspectGoogleSpreadsheet,
  readGoogleSheetTabRows,
  resolveTargetSpreadsheetId,
} from './googleSheetsApi';
import { normalizeSpreadsheetUrl } from './googleSheetSync';

const CHECKPOINTS_STORAGE_KEY = 'si_aset_backup_checkpoints_v1';
const MAX_LOCAL_CHECKPOINTS = 5;

const VALID_SYSTEM_ROLES = new Set<SystemRole>(['admin', 'teknisi', 'guru', 'siswa', 'pengguna']);
const VALID_PERSON_ROLES = new Set<PersonRole>(PERSON_ROLES);
const VALID_CATEGORIES = new Set<AssetCategory>(ASSET_CATEGORIES);
const VALID_CONDITIONS = new Set<AssetCondition>(ASSET_CONDITIONS);
const VALID_LOAN_STATUSES = new Set<LoanStatus>(LOAN_STATUSES);
const VALID_SCHEDULE_STATUSES = new Set<ScheduleStatus>(SCHEDULE_STATUSES);
const VALID_SCHEDULE_VENUES = new Set<ScheduleVenue>(SCHEDULE_VENUES);
const VALID_MAINTENANCE_STATUSES = new Set<MaintenanceStatus>(MAINTENANCE_STATUSES);

export function buildBackupPayload(
  data: AppDataSnapshot,
  branding: BrandingSettings = DEFAULT_BRANDING,
  googleSheetSettings: GoogleSheetSettings = DEFAULT_GOOGLE_SHEET_SETTINGS,
  options?: { source?: DatabaseBackupPayload['source']; note?: string }
): DatabaseBackupPayload {
  return {
    version: 1,
    app: branding.appName || 'SI-ASET DIGITAL',
    createdAt: new Date().toISOString(),
    source: options?.source || 'app-snapshot',
    note: options?.note || '',
    branding: {
      appName: branding.appName,
      appSubtitle: branding.appSubtitle,
      schoolName: branding.schoolName,
      logoDataUrl: branding.logoDataUrl || '',
    },
    googleSheetSettings: {
      sheetUrl: googleSheetSettings.sheetUrl,
      webAppUrl: googleSheetSettings.webAppUrl,
      autoSync: googleSheetSettings.autoSync,
      lastSyncAt: googleSheetSettings.lastSyncAt,
    },
    data: {
      assets: [...data.assets],
      loans: [...data.loans],
      assetLocks: [...data.assetLocks],
      schedules: [...data.schedules],
      maintenances: [...data.maintenances],
      attendances: [...data.attendances],
      users: [...data.users],
      invites: data.invites ? [...data.invites] : [],
    },
  };
}

export function downloadBackupJsonFile(payload: DatabaseBackupPayload, customPrefix = 'si-aset-backup') {
  const stamp = payload.createdAt.slice(0, 16).replace('T', '_').replace(/:/g, '-');
  const filename = `${customPrefix}-${stamp}.json`;
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return filename;
}

export function parseBackupJsonFile(rawText: string): DatabaseBackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('File backup tidak valid atau bukan format JSON yang benar.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Struktur file backup tidak valid.');
  }

  const obj = parsed as Record<string, unknown>;
  const rawData = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
    string,
    unknown
  >;

  const assets = Array.isArray(rawData.assets) ? (rawData.assets as Asset[]) : [];
  const loans = Array.isArray(rawData.loans) ? (rawData.loans as Loan[]) : [];
  const assetLocks = Array.isArray(rawData.assetLocks) ? (rawData.assetLocks as AssetLock[]) : [];
  const schedules = Array.isArray(rawData.schedules) ? (rawData.schedules as LabSchedule[]) : [];
  const maintenances = Array.isArray(rawData.maintenances)
    ? (rawData.maintenances as Maintenance[])
    : [];
  const attendances = Array.isArray(rawData.attendances)
    ? (rawData.attendances as Attendance[])
    : [];
  const users = Array.isArray(rawData.users) ? (rawData.users as UserProfile[]) : [];

  const totalItems =
    assets.length +
    loans.length +
    schedules.length +
    maintenances.length +
    attendances.length +
    users.length;

  if (totalItems === 0 && !obj.data) {
    throw new Error('File backup tidak mengandung data tabel SI-ASET DIGITAL.');
  }

  return {
    version: 1,
    app: typeof obj.app === 'string' && obj.app.trim() ? obj.app.trim() : 'SI-ASET DIGITAL',
    createdAt:
      typeof obj.createdAt === 'string' && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : new Date().toISOString(),
    source:
      obj.source === 'google-sheet' || obj.source === 'checkpoint'
        ? obj.source
        : 'app-snapshot',
    note: typeof obj.note === 'string' ? obj.note : '',
    branding:
      obj.branding && typeof obj.branding === 'object'
        ? (obj.branding as BrandingSettings)
        : undefined,
    googleSheetSettings:
      obj.googleSheetSettings && typeof obj.googleSheetSettings === 'object'
        ? (obj.googleSheetSettings as GoogleSheetSettings)
        : undefined,
    data: {
      assets,
      loans,
      assetLocks,
      schedules,
      maintenances,
      attendances,
      users,
      invites: Array.isArray(rawData.invites) ? rawData.invites : [],
    },
  };
}

export function listLocalBackupCheckpoints(): LocalBackupCheckpoint[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(CHECKPOINTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LocalBackupCheckpoint =>
        Boolean(item && typeof item.id === 'string' && item.payload?.data)
    );
  } catch {
    return [];
  }
}

export function saveLocalBackupCheckpoint(
  payload: DatabaseBackupPayload,
  label = ''
): LocalBackupCheckpoint[] {
  const existing = listLocalBackupCheckpoints();
  const checkpointPayload: DatabaseBackupPayload = {
    ...payload,
    source: 'checkpoint',
    note: label.trim() || payload.note || '',
  };
  const entry: LocalBackupCheckpoint = {
    id: `bk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    label:
      label.trim() ||
      `Backup ${new Date(checkpointPayload.createdAt).toLocaleString('id-ID')}`,
    createdAt: checkpointPayload.createdAt,
    counts: {
      users: checkpointPayload.data.users.length,
      assets: checkpointPayload.data.assets.length,
      loans: checkpointPayload.data.loans.length,
      schedules: checkpointPayload.data.schedules.length,
      maintenances: checkpointPayload.data.maintenances.length,
      attendances: checkpointPayload.data.attendances.length,
    },
    payload: checkpointPayload,
  };

  let next = [entry, ...existing].slice(0, MAX_LOCAL_CHECKPOINTS);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CHECKPOINTS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Retry trimming older checkpoints if localStorage quota is tight
    next = [entry];
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(CHECKPOINTS_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      throw new Error(
        'Penyimpanan browser penuh. Unduh file backup (.JSON) secara langsung atau hapus riwayat lama.'
      );
    }
  }
  return next;
}

export function deleteLocalBackupCheckpoint(id: string): LocalBackupCheckpoint[] {
  const next = listLocalBackupCheckpoints().filter((c) => c.id !== id);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CHECKPOINTS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage error
  }
  return next;
}

function rowsToRecordObjects(rows: string[][]): Record<string, string>[] {
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h ?? '').trim());
  return rows
    .slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => {
      const rec: Record<string, string> = {};
      headers.forEach((header, idx) => {
        if (!header) return;
        rec[header] = idx < row.length ? String(row[idx] ?? '').trim() : '';
      });
      return rec;
    });
}

function pickField(rec: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== '') return rec[k];
  }
  return '';
}

export async function buildBackupFromGoogleSheet(
  sheetUrlOrId: string
): Promise<DatabaseBackupPayload> {
  const spreadsheetId = resolveTargetSpreadsheetId(sheetUrlOrId);
  const info = await inspectGoogleSpreadsheet(spreadsheetId);
  const tabSet = new Set(info.sheets.map((s) => s.title));

  const readTabSafe = async (tabName: string): Promise<Record<string, string>[]> => {
    if (!tabSet.has(tabName)) return [];
    const rows = await readGoogleSheetTabRows(spreadsheetId, tabName, 5000);
    return rowsToRecordObjects(rows);
  };

  const [usersRaw, assetsRaw, loansRaw, schedulesRaw, maintsRaw, attsRaw, settingsRaw] =
    await Promise.all([
      readTabSafe('Users'),
      readTabSafe('Inventaris'),
      readTabSafe('Peminjaman'),
      readTabSafe('Aula_Multimedia'),
      readTabSafe('Pemeliharaan'),
      readTabSafe('Absensi'),
      readTabSafe('Pengaturan'),
    ]);

  const nowIso = new Date().toISOString();

  const users: UserProfile[] = usersRaw
    .map((r, idx): UserProfile | null => {
      const displayName = pickField(r, ['Nama Lengkap', 'displayName']);
      if (!displayName) return null;
      const rawRole = pickField(r, ['Peran', 'role']).toLowerCase() as SystemRole;
      const role: SystemRole = VALID_SYSTEM_ROLES.has(rawRole) ? rawRole : 'pengguna';
      const statusStr = pickField(r, ['Status Aktif', 'active']).toLowerCase();
      const active = statusStr !== 'nonaktif' && statusStr !== 'false';
      const uid = pickField(r, ['UID', 'uid']) || `sheet_user_${idx + 1}`;
      return {
        uid,
        displayName,
        username: pickField(r, ['Username', 'username']),
        role,
        unit: pickField(r, ['Kelas / Unit', 'unit']),
        nisn: pickField(r, ['NISN', 'nisn']),
        nis: pickField(r, ['NIS', 'nis']),
        idNumber: pickField(r, ['NIP / No. ID', 'idNumber']),
        birthPlace: pickField(r, ['Tempat Lahir', 'birthPlace']),
        birthDate: pickField(r, ['Tanggal Lahir', 'birthDate']),
        bio: pickField(r, ['Bio', 'bio']),
        active,
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((u): u is UserProfile => Boolean(u));

  const assets: Asset[] = assetsRaw
    .map((r, idx): Asset | null => {
      const code = pickField(r, ['Kode Aset', 'code']);
      const name = pickField(r, ['Nama Aset', 'name']);
      if (!code && !name) return null;
      const rawCat = pickField(r, ['Kategori', 'category']) as AssetCategory;
      const category: AssetCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'Lainnya';
      const rawCond = pickField(r, ['Kondisi', 'condition']) as AssetCondition;
      const condition: AssetCondition = VALID_CONDITIONS.has(rawCond) ? rawCond : 'Baik';
      const yearNum = Number(pickField(r, ['Tahun', 'procurementYear']));
      const procurementYear =
        Number.isFinite(yearNum) && yearNum >= 1990 && yearNum <= 2100
          ? yearNum
          : new Date().getFullYear();
      return {
        id: pickField(r, ['ID', 'id']) || `sheet_asset_${idx + 1}`,
        code: code || `ASET-${idx + 1}`,
        name: name || code || `Aset ${idx + 1}`,
        category,
        brand: pickField(r, ['Merek', 'brand']) || '-',
        condition,
        location: pickField(r, ['Lokasi', 'location']) || 'Lab Komputer',
        fundingSource: pickField(r, ['Sumber Dana', 'fundingSource']),
        procurementYear,
        nextMaintenanceDate: pickField(r, ['Jadwal Perawatan', 'nextMaintenanceDate']),
        labScope: 'smkn1sambeng',
        createdBy: pickField(r, ['Dibuat Oleh', 'createdBy']) || 'sheet-restore',
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((a): a is Asset => Boolean(a));

  const loans: Loan[] = loansRaw
    .map((r, idx): Loan | null => {
      const assetCode = pickField(r, ['Kode Aset', 'assetCode']);
      const assetName = pickField(r, ['Nama Aset', 'assetName']);
      const borrowerName = pickField(r, ['Peminjam', 'borrowerName']);
      if (!borrowerName && !assetCode) return null;
      const rawRole = pickField(r, ['Peran', 'borrowerRole']) as PersonRole;
      const borrowerRole: PersonRole = VALID_PERSON_ROLES.has(rawRole) ? rawRole : 'Siswa';
      const rawStatus = pickField(r, ['Status', 'status']) as LoanStatus;
      const status: LoanStatus = VALID_LOAN_STATUSES.has(rawStatus) ? rawStatus : 'Menunggu';
      return {
        id: pickField(r, ['ID', 'id']) || `sheet_loan_${idx + 1}`,
        assetId: pickField(r, ['ID Aset', 'assetId']),
        assetCode: assetCode || '-',
        assetName: assetName || assetCode || '-',
        requesterId: pickField(r, ['UID Pemohon', 'requesterId']) || 'sheet-restore',
        borrowerName: borrowerName || 'Peminjam',
        borrowerRole,
        unit: pickField(r, ['Kelas / Unit', 'unit']) || '-',
        borrowDate: pickField(r, ['Tgl Pinjam', 'borrowDate']) || nowIso.slice(0, 10),
        returnDate: pickField(r, ['Tgl Kembali', 'returnDate']) || nowIso.slice(0, 10),
        lessonPeriod: pickField(r, ['Jam Ke', 'lessonPeriod']),
        borrowTime: pickField(r, ['Jam Pinjam', 'borrowTime']),
        returnTime: pickField(r, ['Jam Kembali', 'returnTime']),
        purpose: pickField(r, ['Keperluan', 'purpose']) || 'Peminjaman perangkat',
        status,
        notes: pickField(r, ['Catatan', 'notes']),
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((l): l is Loan => Boolean(l));

  const schedules: LabSchedule[] = schedulesRaw
    .map((r, idx): LabSchedule | null => {
      const activity = pickField(r, ['Kegiatan', 'activity']);
      if (!activity) return null;
      const rawVenue = pickField(r, ['Ruangan', 'venue']) as ScheduleVenue;
      const venue: ScheduleVenue = VALID_SCHEDULE_VENUES.has(rawVenue) ? rawVenue : 'Aula';
      const rawRole = pickField(r, ['Peran', 'requesterRole']) as PersonRole;
      const requesterRole: PersonRole = VALID_PERSON_ROLES.has(rawRole) ? rawRole : 'Guru';
      const rawStatus = pickField(r, ['Status', 'status']) as ScheduleStatus;
      const status: ScheduleStatus = VALID_SCHEDULE_STATUSES.has(rawStatus)
        ? rawStatus
        : 'Menunggu';
      const countNum = Number(pickField(r, ['Peserta', 'participantCount']));
      return {
        id: pickField(r, ['ID', 'id']) || `sheet_sched_${idx + 1}`,
        venue,
        date: pickField(r, ['Tgl Mulai', 'date']) || nowIso.slice(0, 10),
        endDate: pickField(r, ['Tgl Selesai', 'endDate']) || pickField(r, ['Tgl Mulai', 'date']),
        startTime: pickField(r, ['Jam Mulai', 'startTime']) || '07:00',
        endTime: pickField(r, ['Jam Selesai', 'endTime']) || '09:00',
        lessonPeriod: pickField(r, ['Jam Ke', 'lessonPeriod']),
        activity,
        setupType: pickField(r, ['Penataan', 'setupType']) || 'Reguler / KBM',
        participantCount: Number.isFinite(countNum) && countNum >= 0 ? countNum : 0,
        equipmentNeeds: pickField(r, ['Kebutuhan Alat', 'equipmentNeeds']),
        notes: pickField(r, ['Catatan', 'notes']),
        adminNotes: pickField(r, ['Catatan Admin', 'adminNotes']),
        requesterId: pickField(r, ['UID Pemohon', 'requesterId']) || 'sheet-restore',
        requesterName: pickField(r, ['Pemohon', 'requesterName']) || 'Pemohon',
        requesterRole,
        unit: pickField(r, ['Kelas / Unit', 'unit']) || '-',
        status,
        labScope: 'smkn1sambeng',
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((s): s is LabSchedule => Boolean(s));

  const maintenances: Maintenance[] = maintsRaw
    .map((r, idx): Maintenance | null => {
      const issue = pickField(r, ['Keluhan', 'issue']);
      const assetCode = pickField(r, ['Kode Aset', 'assetCode']);
      if (!issue && !assetCode) return null;
      const rawStatus = pickField(r, ['Status', 'status']) as MaintenanceStatus;
      const status: MaintenanceStatus = VALID_MAINTENANCE_STATUSES.has(rawStatus)
        ? rawStatus
        : 'Dijadwalkan';
      const rawCond = pickField(r, ['Kondisi Akhir', 'resultingCondition']) as AssetCondition;
      const resultingCondition: AssetCondition = VALID_CONDITIONS.has(rawCond)
        ? rawCond
        : 'Baik';
      return {
        id: pickField(r, ['ID', 'id']) || `sheet_maint_${idx + 1}`,
        assetId: pickField(r, ['ID Aset', 'assetId']),
        assetCode: assetCode || '-',
        assetName: pickField(r, ['Nama Aset', 'assetName']) || assetCode || '-',
        issue: issue || 'Perawatan perangkat',
        actionTaken: pickField(r, ['Tindakan', 'actionTaken']),
        technicianName: pickField(r, ['Teknisi', 'technicianName']) || 'Teknisi Lab',
        maintenanceDate: pickField(r, ['Tanggal', 'maintenanceDate']) || nowIso.slice(0, 10),
        status,
        resultingCondition,
        createdBy: pickField(r, ['Dibuat Oleh', 'createdBy']) || 'sheet-restore',
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((m): m is Maintenance => Boolean(m));

  const attendances: Attendance[] = attsRaw
    .map((r, idx): Attendance | null => {
      const visitorName = pickField(r, ['Nama Pengunjung', 'visitorName']);
      if (!visitorName) return null;
      const rawRole = pickField(r, ['Peran', 'visitorRole']) as PersonRole;
      const visitorRole: PersonRole = VALID_PERSON_ROLES.has(rawRole) ? rawRole : 'Siswa';
      return {
        id: pickField(r, ['ID', 'id']) || `sheet_att_${idx + 1}`,
        userId: pickField(r, ['UID Pengguna', 'userId']) || 'sheet-restore',
        date: pickField(r, ['Tanggal', 'date']) || nowIso.slice(0, 10),
        checkInTime: pickField(r, ['Jam Masuk', 'checkInTime']) || '07:00',
        checkOutTime: pickField(r, ['Jam Keluar', 'checkOutTime']),
        visitorName,
        visitorRole,
        unit: pickField(r, ['Kelas / Unit', 'unit']) || '-',
        activity: pickField(r, ['Kegiatan', 'activity']) || 'Kunjungan Lab',
        workstation: pickField(r, ['Workstation', 'workstation']),
        notes: pickField(r, ['Catatan', 'notes']),
        createdAt: pickField(r, ['Dibuat', 'createdAt']) || nowIso,
        updatedAt: pickField(r, ['Diperbarui', 'updatedAt']) || nowIso,
      };
    })
    .filter((a): a is Attendance => Boolean(a));

  const settingsMap = new Map<string, string>();
  settingsRaw.forEach((r) => {
    const k = pickField(r, ['Kunci', 'key']);
    const v = pickField(r, ['Nilai', 'value']);
    if (k) settingsMap.set(k, v);
  });

  const branding: BrandingSettings | undefined =
    settingsMap.has('appName') || settingsMap.has('schoolName')
      ? {
          appName: settingsMap.get('appName') || DEFAULT_BRANDING.appName,
          appSubtitle: settingsMap.get('appSubtitle') || DEFAULT_BRANDING.appSubtitle,
          schoolName: settingsMap.get('schoolName') || DEFAULT_BRANDING.schoolName,
        }
      : undefined;

  return {
    version: 1,
    app: branding?.appName || 'SI-ASET DIGITAL',
    createdAt: nowIso,
    source: 'google-sheet',
    note: `Diambil dari Google Sheet "${info.title}" (${spreadsheetId})`,
    branding,
    googleSheetSettings: {
      ...DEFAULT_GOOGLE_SHEET_SETTINGS,
      sheetUrl: normalizeSpreadsheetUrl(spreadsheetId),
    },
    data: {
      assets,
      loans,
      assetLocks: [],
      schedules,
      maintenances,
      attendances,
      users,
      invites: [],
    },
  };
}
