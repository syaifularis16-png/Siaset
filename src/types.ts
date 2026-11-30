export interface BrandingSettings {
  appName: string;
  appSubtitle: string;
  schoolName: string;
  logoDataUrl?: string;
}

export const DEFAULT_BRANDING: BrandingSettings = {
  appName: 'SI-ASET DIGITAL',
  appSubtitle: 'Sistem Pelayanan Laboratorium Komputer',
  schoolName: 'SMK Negeri 1 Sambeng',
  logoDataUrl: '',
};

export const DEFAULT_GOOGLE_SHEET_ID = '1oTIjMb9fzfyqj6QhOyzuA9pkkYTcSZGKe2vEhUTCEuw';
export const DEFAULT_GOOGLE_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1oTIjMb9fzfyqj6QhOyzuA9pkkYTcSZGKe2vEhUTCEuw/edit';

export interface GoogleSheetSettings {
  sheetUrl: string;
  webAppUrl: string;
  autoSync: boolean;
  lastSyncAt: string;
}

export const DEFAULT_GOOGLE_SHEET_SETTINGS: GoogleSheetSettings = {
  sheetUrl: DEFAULT_GOOGLE_SHEET_URL,
  webAppUrl: '',
  autoSync: false,
  lastSyncAt: '',
};

export type SystemRole = 'admin' | 'teknisi' | 'guru' | 'siswa' | 'pengguna';
export type PersonRole = 'Guru' | 'Siswa' | 'Teknisi' | 'Staf';
export type AssetCategory =
  | 'Komputer'
  | 'Monitor'
  | 'Printer'
  | 'Jaringan'
  | 'Proyektor'
  | 'Periferal'
  | 'Lainnya';
export type AssetCondition = 'Baik' | 'Perlu perawatan' | 'Rusak';
export type LoanStatus = 'Menunggu' | 'Disetujui' | 'Dipinjam' | 'Dikembalikan' | 'Ditolak';
export type ScheduleStatus = 'Menunggu' | 'Disetujui' | 'Ditolak' | 'Selesai';
export type ScheduleVenue = 'Aula' | 'Multimedia';
export type MaintenanceStatus = 'Dijadwalkan' | 'Dalam Proses' | 'Selesai';

export interface UserProfile {
  uid: string;
  username: string;
  displayName: string;
  role: SystemRole;
  unit: string;
  idNumber: string;
  nisn?: string;
  nis?: string;
  birthPlace?: string;
  birthDate?: string;
  bio: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserPrivateInfo {
  uid: string;
  email: string;
  phone: string;
  updatedAt: string;
}

export interface UserInvite {
  id: string;
  email: string;
  displayName: string;
  username: string;
  role: SystemRole;
  unit: string;
  idNumber: string;
  phone: string;
  bio: string;
  active: boolean;
  claimed: boolean;
  claimedByUid: string;
  invitedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Asset {
  id: string;
  code: string;
  name: string;
  category: AssetCategory;
  brand: string;
  condition: AssetCondition;
  location: string;
  fundingSource: string;
  procurementYear: number;
  nextMaintenanceDate: string;
  labScope: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Loan {
  id: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  requesterId: string;
  borrowerName: string;
  borrowerRole: PersonRole;
  unit: string;
  borrowDate: string;
  returnDate: string;
  lessonPeriod: string;
  borrowTime: string;
  returnTime: string;
  purpose: string;
  status: LoanStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssetLock {
  assetId: string;
  loanId: string;
  requesterId: string;
  status: 'Disetujui' | 'Dipinjam';
  labScope: string;
  updatedAt: string;
}

export interface LabSchedule {
  id: string;
  venue: ScheduleVenue;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  lessonPeriod: string;
  activity: string;
  setupType: string;
  participantCount: number;
  equipmentNeeds: string;
  notes: string;
  adminNotes: string;
  requesterId: string;
  requesterName: string;
  requesterRole: PersonRole;
  unit: string;
  status: ScheduleStatus;
  labScope: string;
  createdAt: string;
  updatedAt: string;
}

export interface Maintenance {
  id: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  issue: string;
  actionTaken: string;
  technicianName: string;
  maintenanceDate: string;
  status: MaintenanceStatus;
  resultingCondition: AssetCondition;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Attendance {
  id: string;
  userId: string;
  date: string;
  checkInTime: string;
  checkOutTime: string;
  visitorName: string;
  visitorRole: PersonRole;
  unit: string;
  activity: string;
  workstation: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppDataSnapshot {
  assets: Asset[];
  loans: Loan[];
  assetLocks: AssetLock[];
  schedules: LabSchedule[];
  maintenances: Maintenance[];
  attendances: Attendance[];
  users: UserProfile[];
  invites?: UserInvite[];
}

export type RestoreBackupMode = 'merge' | 'replace';

export interface DatabaseBackupPayload {
  version: 1;
  app: string;
  createdAt: string;
  source: 'app-snapshot' | 'google-sheet' | 'checkpoint';
  note?: string;
  branding?: BrandingSettings;
  googleSheetSettings?: GoogleSheetSettings;
  data: AppDataSnapshot;
}

export interface LocalBackupCheckpoint {
  id: string;
  label: string;
  createdAt: string;
  counts: {
    users: number;
    assets: number;
    loans: number;
    schedules: number;
    maintenances: number;
    attendances: number;
  };
  payload: DatabaseBackupPayload;
}

export interface RestoreBackupResult {
  users: number;
  assets: number;
  loans: number;
  schedules: number;
  maintenances: number;
  attendances: number;
  settingsUpdated: boolean;
  deleted: number;
  skipped: number;
  errors: string[];
}

export const ASSET_CATEGORIES: AssetCategory[] = [
  'Komputer',
  'Monitor',
  'Printer',
  'Jaringan',
  'Proyektor',
  'Periferal',
  'Lainnya',
];

export const ASSET_CONDITIONS: AssetCondition[] = ['Baik', 'Perlu perawatan', 'Rusak'];

export const PERSON_ROLES: PersonRole[] = ['Guru', 'Siswa', 'Teknisi', 'Staf'];

export const SYSTEM_ROLES: { value: SystemRole; label: string }[] = [
  { value: 'admin', label: 'Administrator' },
  { value: 'teknisi', label: 'Teknisi Lab' },
  { value: 'guru', label: 'Guru' },
  { value: 'siswa', label: 'Siswa' },
  { value: 'pengguna', label: 'Pengguna Umum' },
];

export const LOAN_STATUSES: LoanStatus[] = [
  'Menunggu',
  'Disetujui',
  'Dipinjam',
  'Dikembalikan',
  'Ditolak',
];

export const SCHEDULE_STATUSES: ScheduleStatus[] = [
  'Menunggu',
  'Disetujui',
  'Ditolak',
  'Selesai',
];

export const SCHEDULE_VENUES: ScheduleVenue[] = ['Aula', 'Multimedia'];

export const SCHEDULE_VENUE_META: Record<
  ScheduleVenue,
  { capacity: number; subtitle: string; defaultFacilities: string[] }
> = {
  Aula: {
    capacity: 250,
    subtitle: 'Ruang serbaguna besar untuk rapat, seminar, upacara, dan acara sekolah',
    defaultFacilities: ['Sound System & Mic', 'Proyektor & Layar', 'Podium & Meja Tamu'],
  },
  Multimedia: {
    capacity: 40,
    subtitle: 'Ruang praktik komputer multimedia, editing, presentasi, dan live streaming',
    defaultFacilities: ['Proyektor & Layar', 'Laptop Operator', 'Internet / Live Stream'],
  },
};

export const SCHEDULE_SETUP_TYPES: string[] = [
  'Reguler / KBM',
  'Rapat / Koordinasi',
  'Seminar / Sosialisasi',
  'Praktikum / Ujian',
  'Lomba / Acara Khusus',
];

export const SCHEDULE_EQUIPMENT_OPTIONS: string[] = [
  'Proyektor & Layar',
  'Sound System & Mic',
  'Laptop Operator',
  'Internet / Live Stream',
  'Podium & Meja Tamu',
  'Papan Tulis / Flipchart',
];

export const MAINTENANCE_STATUSES: MaintenanceStatus[] = [
  'Dijadwalkan',
  'Dalam Proses',
  'Selesai',
];

export interface LessonPeriodOption {
  value: string;
  label: string;
  startTime: string;
  endTime: string;
}

export const LESSON_PERIOD_OPTIONS: LessonPeriodOption[] = [
  { value: 'Jam ke-1', label: 'Jam ke-1 (07:00 - 07:45)', startTime: '07:00', endTime: '07:45' },
  { value: 'Jam ke-2', label: 'Jam ke-2 (07:45 - 08:30)', startTime: '07:45', endTime: '08:30' },
  { value: 'Jam ke-3', label: 'Jam ke-3 (08:30 - 09:15)', startTime: '08:30', endTime: '09:15' },
  { value: 'Jam ke-4', label: 'Jam ke-4 (09:30 - 10:15)', startTime: '09:30', endTime: '10:15' },
  { value: 'Jam ke-5', label: 'Jam ke-5 (10:15 - 11:00)', startTime: '10:15', endTime: '11:00' },
  { value: 'Jam ke-6', label: 'Jam ke-6 (11:00 - 11:45)', startTime: '11:00', endTime: '11:45' },
  { value: 'Jam ke-7', label: 'Jam ke-7 (12:15 - 13:00)', startTime: '12:15', endTime: '13:00' },
  { value: 'Jam ke-8', label: 'Jam ke-8 (13:00 - 13:45)', startTime: '13:00', endTime: '13:45' },
  { value: 'Jam ke-9', label: 'Jam ke-9 (13:45 - 14:30)', startTime: '13:45', endTime: '14:30' },
  { value: 'Jam ke-10', label: 'Jam ke-10 (14:30 - 15:15)', startTime: '14:30', endTime: '15:15' },
  { value: 'Jam ke-11', label: 'Jam ke-11 (15:15 - 16:00)', startTime: '15:15', endTime: '16:00' },
  { value: 'Jam ke-12', label: 'Jam ke-12 (16:00 - 16:45)', startTime: '16:00', endTime: '16:45' },
  { value: 'Di luar jam KBM', label: 'Di luar jam KBM (Custom)', startTime: '07:00', endTime: '08:30' },
];

export function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayIsoDate(): string {
  return toLocalIsoDate(new Date());
}

export function currentHmTime(): string {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}
