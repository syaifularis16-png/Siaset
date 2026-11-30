import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  linkWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  type User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  getSecondaryAuth,
  googleProvider,
  handleFirestoreError,
  logFirestoreError,
  OperationType,
} from './firebase';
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
  type GoogleSheetSettings,
  type LabSchedule,
  type Loan,
  type LoanStatus,
  type Maintenance,
  type MaintenanceStatus,
  type PersonRole,
  type RestoreBackupMode,
  type RestoreBackupResult,
  type DatabaseBackupPayload,
  type ScheduleStatus,
  type ScheduleVenue,
  type SystemRole,
  type UserInvite,
  type UserPrivateInfo,
  type UserProfile,
} from '../types';

const BOOTSTRAP_ADMIN_EMAILS = new Set([
  'syaifularis16@guru.sma.belajar.id',
  'yuliwinarsih771@guru.sma.belajar.id',
]);

const ALLOWED_ROLES = new Set<SystemRole>(['admin', 'teknisi', 'guru', 'siswa', 'pengguna']);
const ALLOWED_SELF_ROLES = new Set<SystemRole>(['guru', 'siswa', 'pengguna']);
const ALLOWED_PERSON_ROLES = new Set<PersonRole>(PERSON_ROLES);
const ALLOWED_ASSET_CATEGORIES = new Set<AssetCategory>(ASSET_CATEGORIES);
const ALLOWED_ASSET_CONDITIONS = new Set<AssetCondition>(ASSET_CONDITIONS);
const ALLOWED_LOAN_STATUSES = new Set<LoanStatus>(LOAN_STATUSES);
const ALLOWED_SCHEDULE_STATUSES = new Set<ScheduleStatus>(SCHEDULE_STATUSES);
const ALLOWED_SCHEDULE_VENUES = new Set<ScheduleVenue>(SCHEDULE_VENUES);
const ALLOWED_MAINTENANCE_STATUSES = new Set<MaintenanceStatus>(MAINTENANCE_STATUSES);

function clampStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sanitizeUsername(val: unknown): string {
  if (typeof val !== 'string') return '';
  return val
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function deriveEnvelopeKey(
  usernameKey: string,
  password: string,
  salt: Uint8Array
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${usernameKey}:${password}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptEmailEnvelope(
  usernameKey: string,
  password: string,
  email: string
): Promise<{ salt: string; iv: string; encryptedEmail: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveEnvelopeKey(usernameKey, password, salt);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    new TextEncoder().encode(email)
  );
  return {
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    encryptedEmail: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

async function decryptEmailEnvelope(
  usernameKey: string,
  password: string,
  envelope: { salt: string; iv: string; encryptedEmail: string }
): Promise<string> {
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const cipher = base64ToBytes(envelope.encryptedEmail);
  const key = await deriveEnvelopeKey(usernameKey, password, salt);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(cipher)
  );
  return new TextDecoder().decode(plainBuf);
}

async function toFirebaseAuthPassword(rawPassword: string): Promise<string> {
  if (rawPassword.length >= 6) return rawPassword;
  const bytes = new TextEncoder().encode(`sipalak-auth-v1:${rawPassword}`);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `sp_${hex.slice(0, 29)}`;
  }
  return `sp_${bytesToBase64(bytes)}`;
}

const USERNAME_EMAIL_CACHE_PREFIX = 'sipalak_uemail:';
const BRANDING_CACHE_KEY = 'sipalak_branding_cache_v1';
const SESSION_CACHE_PREFIX = 'sipalak_session_v1:';
const SNAPSHOT_CACHE_PREFIX = 'sipalak_snapshot_v1:';
const roleCache = new Map<string, SystemRole>();
const inFlightSessions = new Map<string, Promise<SessionResolution>>();

export function getCachedBranding(): BrandingSettings | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(BRANDING_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BrandingSettings>;
    if (!parsed || typeof parsed.appName !== 'string') return null;
    return {
      appName: resolveBrandingAppName(parsed.appName),
      appSubtitle: clampStr(parsed.appSubtitle, 120) || DEFAULT_BRANDING.appSubtitle,
      schoolName: clampStr(parsed.schoolName, 100) || DEFAULT_BRANDING.schoolName,
      logoDataUrl: typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : '',
    };
  } catch {
    return null;
  }
}

export function setCachedBranding(branding: BrandingSettings): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(branding));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedSession(
  uid: string
): { profile: UserProfile; privateInfo: UserPrivateInfo } | null {
  try {
    if (typeof window === 'undefined' || !uid) return null;
    const raw = window.localStorage.getItem(`${SESSION_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      profile?: UserProfile;
      privateInfo?: UserPrivateInfo;
    };
    if (
      !parsed?.profile ||
      parsed.profile.uid !== uid ||
      parsed.profile.active === false ||
      !parsed.privateInfo ||
      parsed.privateInfo.uid !== uid
    ) {
      return null;
    }
    return { profile: parsed.profile, privateInfo: parsed.privateInfo };
  } catch {
    return null;
  }
}

export function setCachedSession(
  uid: string,
  profile: UserProfile,
  privateInfo: UserPrivateInfo
): void {
  try {
    if (typeof window === 'undefined' || !uid) return;
    window.localStorage.setItem(
      `${SESSION_CACHE_PREFIX}${uid}`,
      JSON.stringify({ profile, privateInfo })
    );
  } catch {
    // Ignore storage errors
  }
}

export function clearCachedSession(uid: string): void {
  try {
    if (typeof window === 'undefined' || !uid) return;
    window.localStorage.removeItem(`${SESSION_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore storage errors
  }
}

export function getCachedSnapshot(uid: string): AppDataSnapshot | null {
  try {
    if (typeof window === 'undefined' || !uid) return null;
    const raw = window.localStorage.getItem(`${SNAPSHOT_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppDataSnapshot>;
    if (!parsed || !Array.isArray(parsed.assets)) return null;
    return {
      assets: Array.isArray(parsed.assets) ? parsed.assets : [],
      loans: Array.isArray(parsed.loans) ? parsed.loans : [],
      assetLocks: Array.isArray(parsed.assetLocks) ? parsed.assetLocks : [],
      schedules: Array.isArray(parsed.schedules) ? parsed.schedules : [],
      maintenances: Array.isArray(parsed.maintenances) ? parsed.maintenances : [],
      attendances: Array.isArray(parsed.attendances) ? parsed.attendances : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      invites: Array.isArray(parsed.invites) ? parsed.invites : [],
    };
  } catch {
    return null;
  }
}

export function setCachedSnapshot(uid: string, snapshot: AppDataSnapshot): void {
  try {
    if (typeof window === 'undefined' || !uid) return;
    window.localStorage.setItem(`${SNAPSHOT_CACHE_PREFIX}${uid}`, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCachedSnapshot(uid: string): void {
  try {
    if (typeof window === 'undefined' || !uid) return;
    window.localStorage.removeItem(`${SNAPSHOT_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore storage errors
  }
}

function getCachedUsernameEmail(usernameKey: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const val = window.localStorage.getItem(`${USERNAME_EMAIL_CACHE_PREFIX}${usernameKey}`);
    return val && val.includes('@') ? val : null;
  } catch {
    return null;
  }
}

function setCachedUsernameEmail(usernameKey: string, email: string): void {
  try {
    if (typeof window === 'undefined' || !usernameKey || !email.includes('@')) return;
    window.localStorage.setItem(`${USERNAME_EMAIL_CACHE_PREFIX}${usernameKey}`, email.toLowerCase());
  } catch {
    // Ignore storage quota errors
  }
}

function clearCachedUsernameEmail(usernameKey: string): void {
  try {
    if (typeof window === 'undefined' || !usernameKey) return;
    window.localStorage.removeItem(`${USERNAME_EMAIL_CACHE_PREFIX}${usernameKey}`);
  } catch {
    // Ignore storage errors
  }
}

async function upsertUsernameEnvelope(
  uid: string,
  usernameKey: string,
  password: string,
  email: string
): Promise<void> {
  if (!usernameKey) return;
  const envRef = doc(db, 'username_auth', usernameKey);
  const existing = await getDoc(envRef);
  if (existing.exists() && existing.data().uid !== uid) {
    throw new Error(`Nama pengguna "${usernameKey}" sudah digunakan oleh akun lain.`);
  }
  const encrypted = await encryptEmailEnvelope(usernameKey, password, email);
  await setDoc(envRef, {
    uid,
    salt: encrypted.salt,
    iv: encrypted.iv,
    encryptedEmail: encrypted.encryptedEmail,
    updatedAt: serverTimestamp(),
  });
  setCachedUsernameEmail(usernameKey, email);
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function mapUserProfileDoc(id: string, data: DocumentData): UserProfile {
  return {
    uid: typeof data.uid === 'string' && data.uid ? data.uid : id,
    username: typeof data.username === 'string' ? data.username : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : 'Pengguna',
    role: ALLOWED_ROLES.has(data.role as SystemRole) ? (data.role as SystemRole) : 'pengguna',
    unit: typeof data.unit === 'string' ? data.unit : '',
    idNumber: typeof data.idNumber === 'string' ? data.idNumber : '',
    nisn: typeof data.nisn === 'string' ? data.nisn : '',
    nis: typeof data.nis === 'string' ? data.nis : '',
    birthPlace: typeof data.birthPlace === 'string' ? data.birthPlace : '',
    birthDate: typeof data.birthDate === 'string' ? data.birthDate : '',
    bio: typeof data.bio === 'string' ? data.bio : '',
    active: data.active !== false,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapUserPrivateDoc(uid: string, data: DocumentData): UserPrivateInfo {
  return {
    uid: typeof data.uid === 'string' && data.uid ? data.uid : uid,
    email: typeof data.email === 'string' ? data.email : '',
    phone: typeof data.phone === 'string' ? data.phone : '',
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapUserInviteDoc(id: string, data: DocumentData): UserInvite {
  return {
    id,
    email: typeof data.email === 'string' ? data.email : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    username: typeof data.username === 'string' ? data.username : '',
    role: ALLOWED_ROLES.has(data.role as SystemRole) ? (data.role as SystemRole) : 'guru',
    unit: typeof data.unit === 'string' ? data.unit : '',
    idNumber: typeof data.idNumber === 'string' ? data.idNumber : '',
    phone: typeof data.phone === 'string' ? data.phone : '',
    bio: typeof data.bio === 'string' ? data.bio : '',
    active: data.active !== false,
    claimed: data.claimed === true,
    claimedByUid: typeof data.claimedByUid === 'string' ? data.claimedByUid : '',
    invitedBy: typeof data.invitedBy === 'string' ? data.invitedBy : '',
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapAssetDoc(id: string, data: DocumentData): Asset {
  return {
    id,
    code: String(data.code ?? ''),
    name: String(data.name ?? ''),
    category: ALLOWED_ASSET_CATEGORIES.has(data.category as AssetCategory)
      ? (data.category as AssetCategory)
      : 'Lainnya',
    brand: String(data.brand ?? ''),
    condition: ALLOWED_ASSET_CONDITIONS.has(data.condition as AssetCondition)
      ? (data.condition as AssetCondition)
      : 'Baik',
    location: String(data.location ?? ''),
    fundingSource: String(data.fundingSource ?? ''),
    procurementYear: Number(data.procurementYear ?? 2026),
    nextMaintenanceDate: String(data.nextMaintenanceDate ?? ''),
    labScope: String(data.labScope ?? 'smkn1sambeng'),
    createdBy: String(data.createdBy ?? ''),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapLoanDoc(id: string, data: DocumentData): Loan {
  return {
    id,
    assetId: String(data.assetId ?? ''),
    assetCode: String(data.assetCode ?? ''),
    assetName: String(data.assetName ?? ''),
    requesterId: String(data.requesterId ?? ''),
    borrowerName: String(data.borrowerName ?? ''),
    borrowerRole: ALLOWED_PERSON_ROLES.has(data.borrowerRole as PersonRole)
      ? (data.borrowerRole as PersonRole)
      : 'Guru',
    unit: String(data.unit ?? ''),
    borrowDate: String(data.borrowDate ?? ''),
    returnDate: String(data.returnDate ?? ''),
    lessonPeriod: String(data.lessonPeriod ?? ''),
    borrowTime: String(data.borrowTime ?? ''),
    returnTime: String(data.returnTime ?? ''),
    purpose: String(data.purpose ?? ''),
    status: ALLOWED_LOAN_STATUSES.has(data.status as LoanStatus)
      ? (data.status as LoanStatus)
      : 'Menunggu',
    notes: String(data.notes ?? ''),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapAssetLockDoc(id: string, data: DocumentData): AssetLock {
  const statusRaw = String(data.status ?? 'Disetujui');
  return {
    assetId: String(data.assetId ?? id),
    loanId: String(data.loanId ?? ''),
    requesterId: String(data.requesterId ?? ''),
    status: statusRaw === 'Dipinjam' ? 'Dipinjam' : 'Disetujui',
    labScope: String(data.labScope ?? 'smkn1sambeng'),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapScheduleDoc(id: string, data: DocumentData): LabSchedule {
  const date = String(data.date ?? '');
  const rawEndDate = String(data.endDate ?? '');
  return {
    id,
    venue: ALLOWED_SCHEDULE_VENUES.has(data.venue as ScheduleVenue)
      ? (data.venue as ScheduleVenue)
      : 'Aula',
    date,
    endDate: rawEndDate && rawEndDate >= date ? rawEndDate : date,
    startTime: String(data.startTime ?? ''),
    endTime: String(data.endTime ?? ''),
    lessonPeriod: String(data.lessonPeriod ?? ''),
    activity: String(data.activity ?? ''),
    setupType: String(data.setupType ?? ''),
    participantCount: Math.max(0, Number(data.participantCount ?? 0) || 0),
    equipmentNeeds: String(data.equipmentNeeds ?? ''),
    notes: String(data.notes ?? ''),
    adminNotes: String(data.adminNotes ?? ''),
    requesterId: String(data.requesterId ?? ''),
    requesterName: String(data.requesterName ?? ''),
    requesterRole: ALLOWED_PERSON_ROLES.has(data.requesterRole as PersonRole)
      ? (data.requesterRole as PersonRole)
      : 'Guru',
    unit: String(data.unit ?? ''),
    status: ALLOWED_SCHEDULE_STATUSES.has(data.status as ScheduleStatus)
      ? (data.status as ScheduleStatus)
      : 'Menunggu',
    labScope: String(data.labScope ?? 'smkn1sambeng'),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapMaintenanceDoc(id: string, data: DocumentData): Maintenance {
  return {
    id,
    assetId: String(data.assetId ?? ''),
    assetCode: String(data.assetCode ?? ''),
    assetName: String(data.assetName ?? ''),
    issue: String(data.issue ?? ''),
    actionTaken: String(data.actionTaken ?? ''),
    technicianName: String(data.technicianName ?? ''),
    maintenanceDate: String(data.maintenanceDate ?? ''),
    status: ALLOWED_MAINTENANCE_STATUSES.has(data.status as MaintenanceStatus)
      ? (data.status as MaintenanceStatus)
      : 'Dijadwalkan',
    resultingCondition: ALLOWED_ASSET_CONDITIONS.has(data.resultingCondition as AssetCondition)
      ? (data.resultingCondition as AssetCondition)
      : 'Baik',
    createdBy: String(data.createdBy ?? ''),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapAttendanceDoc(id: string, data: DocumentData): Attendance {
  return {
    id,
    userId: String(data.userId ?? ''),
    date: String(data.date ?? ''),
    checkInTime: String(data.checkInTime ?? ''),
    checkOutTime: String(data.checkOutTime ?? ''),
    visitorName: String(data.visitorName ?? ''),
    visitorRole: ALLOWED_PERSON_ROLES.has(data.visitorRole as PersonRole)
      ? (data.visitorRole as PersonRole)
      : 'Guru',
    unit: String(data.unit ?? ''),
    activity: String(data.activity ?? ''),
    workstation: String(data.workstation ?? ''),
    notes: String(data.notes ?? ''),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function requireCurrentUser(): User {
  const u = auth.currentUser;
  if (!u) {
    throw new Error('Sesi belum aktif. Silakan masuk terlebih dahulu.');
  }
  return u;
}

async function getCurrentUserRole(uid: string): Promise<SystemRole> {
  const current = auth.currentUser;
  if (!current || current.uid !== uid) {
    throw new Error('Sesi belum aktif. Silakan masuk terlebih dahulu.');
  }
  const email = (current.email || '').toLowerCase();
  const isVerifiedBootstrapAdmin = Boolean(
    current.emailVerified && BOOTSTRAP_ADMIN_EMAILS.has(email)
  );
  if (isVerifiedBootstrapAdmin) {
    roleCache.set(uid, 'admin');
    return 'admin';
  }
  const cached = roleCache.get(uid);
  if (cached) return cached;

  const userPath = `users/${uid}`;
  try {
    const [snap, adminSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'admins', uid)).catch(() => null),
    ]);
    if (snap.exists()) {
      const role = snap.data().role as SystemRole;
      if (role === 'admin') {
        const resolvedRole: SystemRole = adminSnap?.exists() ? 'admin' : 'pengguna';
        roleCache.set(uid, resolvedRole);
        return resolvedRole;
      }
      if (ALLOWED_ROLES.has(role)) {
        roleCache.set(uid, role);
        return role;
      }
    }
    roleCache.set(uid, 'pengguna');
    return 'pengguna';
  } catch (err) {
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Sesi belum aktif. Silakan masuk terlebih dahulu.');
    }
    handleFirestoreError(err, OperationType.GET, userPath);
  }
}

export async function signInWithGoogle(): Promise<User> {
  const res = await signInWithPopup(auth, googleProvider);
  return res.user;
}

const prefetchedUsernameKeys = new Set<string>();

async function getDocCacheFirst(ref: DocumentReference<DocumentData>) {
  try {
    const cached = await getDocFromCache(ref);
    if (cached.exists()) return cached;
  } catch {
    // Cache miss
  }
  return getDoc(ref);
}

export function prefetchUsernameEnvelope(identifier: string): void {
  const raw = identifier.trim();
  if (!raw || raw.includes('@')) return;
  const usernameKey = sanitizeUsername(raw);
  if (!usernameKey || usernameKey.length < 2) return;
  if (getCachedUsernameEmail(usernameKey) || prefetchedUsernameKeys.has(usernameKey)) return;
  prefetchedUsernameKeys.add(usernameKey);
  void getDoc(doc(db, 'username_auth', usernameKey)).catch(() => {
    prefetchedUsernameKeys.delete(usernameKey);
  });
}

async function resolveUsernameLoginEmail(
  usernameKey: string,
  password: string,
  forceServer = false
): Promise<string> {
  const ref = doc(db, 'username_auth', usernameKey);
  let envSnap;
  try {
    envSnap = forceServer ? await getDoc(ref) : await getDocCacheFirst(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `username_auth/${usernameKey}`);
  }
  if (!envSnap.exists()) {
    throw new Error('Nama pengguna tidak ditemukan atau belum memiliki kata sandi.');
  }
  const envData = envSnap.data();
  try {
    return await decryptEmailEnvelope(usernameKey, password, {
      salt: String(envData.salt ?? ''),
      iv: String(envData.iv ?? ''),
      encryptedEmail: String(envData.encryptedEmail ?? ''),
    });
  } catch {
    if (!forceServer && envSnap.metadata?.fromCache) {
      return resolveUsernameLoginEmail(usernameKey, password, true);
    }
    throw new Error('Nama pengguna atau kata sandi salah.');
  }
}

export async function signInWithUsernameOrEmail(
  identifier: string,
  password: string
): Promise<User> {
  const raw = identifier.trim();
  if (!raw || !password) {
    throw new Error('Nama pengguna dan kata sandi wajib diisi.');
  }

  const authPassword = await toFirebaseAuthPassword(password);

  if (raw.includes('@')) {
    const res = await signInWithEmailAndPassword(auth, raw.toLowerCase(), authPassword);
    return res.user;
  }

  const usernameKey = sanitizeUsername(raw);
  if (!usernameKey) {
    throw new Error('Format nama pengguna tidak valid.');
  }

  // Fast path: skip Firestore username_auth lookup + 100k PBKDF2 when cached locally
  const cachedEmail = getCachedUsernameEmail(usernameKey);
  if (cachedEmail) {
    try {
      const res = await signInWithEmailAndPassword(auth, cachedEmail, authPassword);
      return res.user;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/too-many-requests') {
        throw err;
      }
      // Verify against Firestore envelope in case user changed email or cache is stale
      let freshEmail: string;
      try {
        freshEmail = await resolveUsernameLoginEmail(usernameKey, password, true);
      } catch (lookupErr) {
        if ((lookupErr as Error)?.message?.includes('tidak ditemukan')) {
          clearCachedUsernameEmail(usernameKey);
        }
        throw err;
      }
      if (freshEmail.toLowerCase() === cachedEmail.toLowerCase()) {
        throw err;
      }
      setCachedUsernameEmail(usernameKey, freshEmail);
      const res = await signInWithEmailAndPassword(auth, freshEmail, authPassword);
      return res.user;
    }
  }

  const loginEmail = await resolveUsernameLoginEmail(usernameKey, password);
  const res = await signInWithEmailAndPassword(auth, loginEmail, authPassword);
  setCachedUsernameEmail(usernameKey, loginEmail);
  return res.user;
}

export async function signInAndResolveSession(
  identifier: string,
  password: string
): Promise<SessionResolution> {
  const user = await signInWithUsernameOrEmail(identifier, password);

  // Instant path 1: local session cache hit -> enter app immediately and verify in background
  const cachedSession = getCachedSession(user.uid);
  if (cachedSession) {
    void resolveFirebaseSession(user).catch(() => {});
    return {
      status: 'ready',
      profile: cachedSession.profile,
      privateInfo: cachedSession.privateInfo,
    };
  }

  // Instant path 2: Firestore IndexedDB cache hit -> enter app immediately and verify in background
  try {
    const email = (user.email || '').trim().toLowerCase();
    const isVerifiedBootstrap = Boolean(user.emailVerified && BOOTSTRAP_ADMIN_EMAILS.has(email));
    const [cachedUserSnap, cachedPrivSnap] = await Promise.all([
      getDocFromCache(doc(db, 'users', user.uid)),
      getDocFromCache(doc(db, 'users', user.uid, 'private', 'info')).catch(() => null),
    ]);
    if (cachedUserSnap.exists()) {
      const profile = mapUserProfileDoc(user.uid, cachedUserSnap.data());
      if (profile.active && (profile.role !== 'admin' || isVerifiedBootstrap)) {
        const privateInfo =
          cachedPrivSnap && cachedPrivSnap.exists()
            ? mapUserPrivateDoc(user.uid, cachedPrivSnap.data())
            : {
                uid: user.uid,
                email: clampStr(email, 120),
                phone: '',
                updatedAt: new Date().toISOString(),
              };
        setCachedSession(user.uid, profile, privateInfo);
        void resolveFirebaseSession(user).catch(() => {});
        return { status: 'ready', profile, privateInfo };
      }
    }
  } catch {
    // Firestore cache miss -> proceed with network resolution
  }

  return resolveFirebaseSession(user);
}

let activeRegistrationPromise: Promise<unknown> | null = null;

export async function registerWithUsernamePassword(input: {
  displayName: string;
  username: string;
  password: string;
  role: SystemRole;
  unit: string;
  idNumber?: string;
  phone?: string;
  email?: string;
}): Promise<{ profile: UserProfile; privateInfo: UserPrivateInfo }> {
  const displayName = clampStr(input.displayName, 80);
  const usernameKey = sanitizeUsername(input.username);
  const password = input.password;
  const role: SystemRole = ALLOWED_SELF_ROLES.has(input.role) ? input.role : 'guru';
  const unit = clampStr(input.unit, 60);
  const idNumber = clampStr(input.idNumber ?? '', 40);
  const phone = clampStr(input.phone ?? '', 30);
  const optionalEmail = clampStr(input.email ?? '', 120).toLowerCase();

  if (!displayName) throw new Error('Nama lengkap wajib diisi.');
  if (!usernameKey) {
    throw new Error('Nama pengguna wajib diisi (huruf kecil, angka, titik, atau strip).');
  }
  if (!password) {
    throw new Error('Kata sandi wajib diisi.');
  }

  const envRef = doc(db, 'username_auth', usernameKey);
  const existingEnv = await getDoc(envRef);
  if (existingEnv.exists()) {
    throw new Error(`Nama pengguna "${usernameKey}" sudah digunakan.`);
  }

  const authEmail =
    optionalEmail && optionalEmail.includes('@')
      ? optionalEmail
      : `${usernameKey}@sipalak.smkn1sambeng.local`;

  const authPassword = await toFirebaseAuthPassword(password);

  const task = (async () => {
    const cred = await createUserWithEmailAndPassword(auth, authEmail, authPassword);
    const uid = cred.user.uid;
    const userDocRef = doc(db, 'users', uid);
    const privateDocRef = doc(db, 'users', uid, 'private', 'info');

    try {
      await setDoc(userDocRef, {
        uid,
        displayName,
        username: usernameKey,
        role,
        unit,
        idNumber,
        bio: '',
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }

    try {
      await setDoc(privateDocRef, {
        uid,
        email: optionalEmail || authEmail,
        phone,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}/private/info`);
    }

    try {
      await upsertUsernameEnvelope(uid, usernameKey, password, authEmail);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `username_auth/${usernameKey}`);
    }

    const [freshSnap, freshPriv] = await Promise.all([getDoc(userDocRef), getDoc(privateDocRef)]);
    const resolvedProfile = mapUserProfileDoc(uid, freshSnap.data() ?? {});
    const resolvedPrivate = mapUserPrivateDoc(
      uid,
      freshPriv.data() ?? { email: optionalEmail || authEmail, phone }
    );
    setCachedSession(uid, resolvedProfile, resolvedPrivate);
    return {
      profile: resolvedProfile,
      privateInfo: resolvedPrivate,
    };
  })();

  activeRegistrationPromise = task;
  try {
    return await task;
  } finally {
    if (activeRegistrationPromise === task) {
      activeRegistrationPromise = null;
    }
  }
}

export async function signOutFirebase(): Promise<void> {
  const uid = auth.currentUser?.uid;
  roleCache.clear();
  inFlightSessions.clear();
  if (uid) {
    clearCachedSession(uid);
    clearCachedSnapshot(uid);
  }
  await signOut(auth);
}

export type SessionResolution =
  | { status: 'ready'; profile: UserProfile; privateInfo: UserPrivateInfo }
  | { status: 'needs_onboarding'; email: string; displayName: string };

export async function resolveFirebaseSession(user: User): Promise<SessionResolution> {
  const existingTask = inFlightSessions.get(user.uid);
  if (existingTask) {
    return existingTask;
  }

  const task = resolveFirebaseSessionInternal(user).finally(() => {
    if (inFlightSessions.get(user.uid) === task) {
      inFlightSessions.delete(user.uid);
    }
  });
  inFlightSessions.set(user.uid, task);
  return task;
}

async function resolveFirebaseSessionInternal(user: User): Promise<SessionResolution> {
  if (activeRegistrationPromise) {
    await activeRegistrationPromise.catch(() => {});
  }
  const uid = user.uid;
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Sesi telah berakhir.');
  }

  const email = (user.email || '').trim().toLowerCase();
  const isVerifiedBootstrap = Boolean(user.emailVerified && BOOTSTRAP_ADMIN_EMAILS.has(email));
  const userDocRef = doc(db, 'users', uid);
  const privateDocRef = doc(db, 'users', uid, 'private', 'info');
  const adminRef = doc(db, 'admins', uid);

  const fetchSessionDocs = () =>
    Promise.all([
      getDoc(userDocRef),
      getDoc(privateDocRef).catch(() => null),
      isVerifiedBootstrap ? Promise.resolve(null) : getDoc(adminRef).catch(() => null),
    ]);

  let userSnap;
  let privateSnap = null;
  let adminSnap = null;
  try {
    [userSnap, privateSnap, adminSnap] = await fetchSessionDocs();
  } catch (err) {
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Sesi telah berakhir.');
    }
    const errCode = (err as { code?: string })?.code;
    if (errCode === 'permission-denied') {
      try {
        await user.getIdToken(true);
        if (!auth.currentUser || auth.currentUser.uid !== uid) {
          throw new Error('Sesi telah berakhir.');
        }
        [userSnap, privateSnap, adminSnap] = await fetchSessionDocs();
      } catch (retryErr) {
        if (!auth.currentUser || auth.currentUser.uid !== uid) {
          throw new Error('Sesi telah berakhir.');
        }
        handleFirestoreError(retryErr, OperationType.GET, `users/${uid}`);
      }
    } else {
      handleFirestoreError(err, OperationType.GET, `users/${uid}`);
    }
  }

  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Sesi telah berakhir.');
  }

  if (userSnap.exists()) {
    const rawUserData = userSnap.data();
    const profile = mapUserProfileDoc(uid, rawUserData);
    if (!profile.active) {
      clearCachedSession(uid);
      clearCachedSnapshot(uid);
      await signOut(auth);
      throw new Error('Akun Anda telah dinonaktifkan oleh Administrator.');
    }

    if (profile.role === 'admin' && !isVerifiedBootstrap) {
      try {
        if (!adminSnap || !adminSnap.exists()) {
          if (
            user.emailVerified &&
            typeof rawUserData.inviteId === 'string' &&
            rawUserData.inviteId
          ) {
            const inviteSnap = await getDoc(doc(db, 'user_invites', rawUserData.inviteId));
            if (inviteSnap.exists() && typeof inviteSnap.data().invitedBy === 'string') {
              await setDoc(adminRef, {
                uid,
                grantedBy: inviteSnap.data().invitedBy,
                createdAt: serverTimestamp(),
              });
            } else {
              profile.role = 'pengguna';
            }
          } else {
            profile.role = 'pengguna';
          }
        }
      } catch (err) {
        if (auth.currentUser?.uid === uid) {
          logFirestoreError(err, OperationType.GET, `admins/${uid}`);
        }
        profile.role = 'pengguna';
      }
    }

    roleCache.set(uid, profile.role);
    if (profile.username && email) {
      setCachedUsernameEmail(sanitizeUsername(profile.username), email);
    }

    let privateInfo: UserPrivateInfo;
    if (privateSnap && privateSnap.exists()) {
      privateInfo = mapUserPrivateDoc(uid, privateSnap.data());
    } else {
      const fallbackEmail = clampStr(email, 120);
      if (auth.currentUser?.uid === uid) {
        void setDoc(privateDocRef, {
          uid,
          email: fallbackEmail,
          phone: '',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      privateInfo = {
        uid,
        email: fallbackEmail,
        phone: '',
        updatedAt: new Date().toISOString(),
      };
    }

    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Sesi telah berakhir.');
    }
    setCachedSession(uid, profile, privateInfo);
    return { status: 'ready', profile, privateInfo };
  }

  // First-time user: check bootstrapped admin (verified email only)
  if (user.emailVerified && BOOTSTRAP_ADMIN_EMAILS.has(email)) {
    const displayName = clampStr(user.displayName || 'Administrator Lab', 80);
    const username = sanitizeUsername(email.split('@')[0] || 'admin');
    try {
      await setDoc(userDocRef, {
        uid,
        displayName,
        username,
        role: 'admin',
        unit: 'Lab Komputer Akuntansi',
        idNumber: '',
        bio: 'Administrator SI-ASET DIGITAL',
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
    }

    try {
      await setDoc(doc(db, 'admins', uid), {
        uid,
        grantedBy: uid,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `admins/${uid}`);
    }

    try {
      await setDoc(privateDocRef, {
        uid,
        email: clampStr(email, 120),
        phone: '',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}/private/info`);
    }

    const [freshSnap, freshPriv] = await Promise.all([getDoc(userDocRef), getDoc(privateDocRef)]);
    const resolvedProfile = mapUserProfileDoc(uid, freshSnap.data() ?? {});
    const resolvedPrivate = mapUserPrivateDoc(uid, freshPriv.data() ?? { email });
    setCachedSession(uid, resolvedProfile, resolvedPrivate);
    return {
      status: 'ready',
      profile: resolvedProfile,
      privateInfo: resolvedPrivate,
    };
  }

  // Check unclaimed pre-registered invite matching verified email
  if (user.emailVerified && email) {
    let inviteSnapList;
    try {
      inviteSnapList = await getDocs(
        query(collection(db, 'user_invites'), where('email', '==', email))
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'user_invites');
    }

    const pendingInvite = inviteSnapList.docs.find((d) => d.data().claimed === false);
    if (pendingInvite) {
      const inv = pendingInvite.data();
      const invRole = ALLOWED_ROLES.has(inv.role as SystemRole)
        ? (inv.role as SystemRole)
        : 'guru';
      const invActive = inv.active !== false;
      const username = sanitizeUsername(inv.username || email.split('@')[0] || 'user');

      try {
        await setDoc(userDocRef, {
          uid,
          inviteId: pendingInvite.id,
          displayName: clampStr(inv.displayName || user.displayName || 'Pengguna', 80),
          username,
          role: invRole,
          unit: clampStr(inv.unit || '', 60),
          idNumber: clampStr(inv.idNumber || '', 40),
          bio: clampStr(inv.bio || '', 240),
          active: invActive,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
      }

      if (invRole === 'admin') {
        try {
          await setDoc(doc(db, 'admins', uid), {
            uid,
            grantedBy: String(inv.invitedBy || uid),
            createdAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `admins/${uid}`);
        }
      }

      try {
        await updateDoc(doc(db, 'user_invites', pendingInvite.id), {
          claimed: true,
          claimedByUid: uid,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `user_invites/${pendingInvite.id}`);
      }

      try {
        await setDoc(privateDocRef, {
          uid,
          email: clampStr(email, 120),
          phone: clampStr(inv.phone || '', 30),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${uid}/private/info`);
      }

      if (!invActive) {
        await signOut(auth);
        throw new Error('Akun Anda berstatus nonaktif. Hubungi Administrator Lab.');
      }

      const [freshSnap, freshPriv] = await Promise.all([getDoc(userDocRef), getDoc(privateDocRef)]);
      const resolvedProfile = mapUserProfileDoc(uid, freshSnap.data() ?? {});
      const resolvedPrivate = mapUserPrivateDoc(uid, freshPriv.data() ?? { email });
      setCachedSession(uid, resolvedProfile, resolvedPrivate);
      return {
        status: 'ready',
        profile: resolvedProfile,
        privateInfo: resolvedPrivate,
      };
    }
  }

  clearCachedSession(uid);
  return {
    status: 'needs_onboarding',
    email,
    displayName: clampStr(user.displayName || '', 80),
  };
}

export async function completeSelfRegistration(input: {
  displayName: string;
  username?: string;
  role: SystemRole;
  unit: string;
  idNumber?: string;
  phone?: string;
  bio?: string;
}): Promise<{ profile: UserProfile; privateInfo: UserPrivateInfo }> {
  const user = requireCurrentUser();
  const uid = user.uid;
  const email = clampStr((user.email || '').toLowerCase(), 120);
  const role: SystemRole = ALLOWED_SELF_ROLES.has(input.role) ? input.role : 'pengguna';
  const displayName = clampStr(input.displayName || user.displayName || 'Pengguna', 80);
  const username = sanitizeUsername(input.username || email.split('@')[0] || uid.slice(0, 12));
  const unit = clampStr(input.unit, 60);
  const idNumber = clampStr(input.idNumber ?? '', 40);
  const phone = clampStr(input.phone ?? '', 30);
  const bio = clampStr(input.bio ?? '', 240);

  if (!displayName) {
    throw new Error('Nama lengkap wajib diisi.');
  }

  const userDocRef = doc(db, 'users', uid);
  const privateDocRef = doc(db, 'users', uid, 'private', 'info');

  try {
    await setDoc(userDocRef, {
      uid,
      displayName,
      username,
      role,
      unit,
      idNumber,
      bio,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
  }

  try {
    await setDoc(privateDocRef, {
      uid,
      email,
      phone,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${uid}/private/info`);
  }

  const [freshSnap, freshPriv] = await Promise.all([getDoc(userDocRef), getDoc(privateDocRef)]);
  const resolvedProfile = mapUserProfileDoc(uid, freshSnap.data() ?? {});
  const resolvedPrivate = mapUserPrivateDoc(uid, freshPriv.data() ?? { email, phone });
  setCachedSession(uid, resolvedProfile, resolvedPrivate);
  return {
    profile: resolvedProfile,
    privateInfo: resolvedPrivate,
  };
}

function sanitizeLogoUrl(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.length > 120000) {
    throw new Error('Ukuran logo terlalu besar. Gunakan gambar beresolusi lebih kecil.');
  }
  if (/^(https:\/\/|data:image\/(png|jpeg|jpg|webp);base64,|\/)/.test(trimmed)) {
    return trimmed;
  }
  throw new Error('Format logo tidak valid. Unggah file gambar atau gunakan URL https://.');
}

function resolveBrandingAppName(raw: unknown): string {
  const cleaned = clampStr(raw, 40);
  if (!cleaned || cleaned.toUpperCase() === 'SIPALAK' || cleaned.toUpperCase() === 'SILAPAK') {
    return DEFAULT_BRANDING.appName;
  }
  return cleaned;
}

export async function getFirestoreBranding(): Promise<BrandingSettings> {
  const path = 'settings/branding';
  try {
    const snap = await getDoc(doc(db, 'settings', 'branding'));
    if (!snap.exists()) return { ...DEFAULT_BRANDING };
    const d = snap.data();
    let logoDataUrl = '';
    try {
      logoDataUrl = sanitizeLogoUrl(d.logoDataUrl);
    } catch {
      logoDataUrl = '';
    }
    return {
      appName: resolveBrandingAppName(d.appName),
      appSubtitle: clampStr(d.appSubtitle, 120) || DEFAULT_BRANDING.appSubtitle,
      schoolName: clampStr(d.schoolName, 100) || DEFAULT_BRANDING.schoolName,
      logoDataUrl,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export function subscribeFirestoreBranding(
  onData: (branding: BrandingSettings) => void
): Unsubscribe {
  let hasLoaded = false;
  return onSnapshot(
    doc(db, 'settings', 'branding'),
    (snap) => {
      hasLoaded = true;
      if (!snap.exists()) {
        const next = { ...DEFAULT_BRANDING };
        setCachedBranding(next);
        onData(next);
        return;
      }
      const d = snap.data();
      let logoDataUrl = '';
      try {
        logoDataUrl = sanitizeLogoUrl(d.logoDataUrl);
      } catch {
        logoDataUrl = '';
      }
      const next: BrandingSettings = {
        appName: resolveBrandingAppName(d.appName),
        appSubtitle: clampStr(d.appSubtitle, 120) || DEFAULT_BRANDING.appSubtitle,
        schoolName: clampStr(d.schoolName, 100) || DEFAULT_BRANDING.schoolName,
        logoDataUrl,
      };
      setCachedBranding(next);
      onData(next);
    },
    (err) => {
      logFirestoreError(err, OperationType.GET, 'settings/branding');
      if (!hasLoaded) {
        onData(getCachedBranding() ?? { ...DEFAULT_BRANDING });
      }
    }
  );
}

export async function saveFirestoreBranding(next: BrandingSettings): Promise<BrandingSettings> {
  const appName = clampStr(next.appName, 40);
  const appSubtitle = clampStr(next.appSubtitle, 120);
  const schoolName = clampStr(next.schoolName, 100);
  const logoDataUrl = sanitizeLogoUrl(next.logoDataUrl ?? '');
  if (!appName || !appSubtitle || !schoolName) {
    throw new Error('Nama aplikasi, subjudul, dan nama instansi wajib diisi.');
  }
  const path = 'settings/branding';
  try {
    await setDoc(doc(db, 'settings', 'branding'), {
      appName,
      appSubtitle,
      schoolName,
      logoDataUrl,
      updatedAt: serverTimestamp(),
    });
    const saved = { appName, appSubtitle, schoolName, logoDataUrl };
    setCachedBranding(saved);
    return saved;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getGoogleSheetSettings(): Promise<GoogleSheetSettings> {
  const path = 'settings/google_sheet';
  try {
    const snap = await getDoc(doc(db, 'settings', 'google_sheet'));
    if (!snap.exists()) {
      return { ...DEFAULT_GOOGLE_SHEET_SETTINGS };
    }
    const d = snap.data();
    return {
      sheetUrl: clampStr(d.sheetUrl, 500) || DEFAULT_GOOGLE_SHEET_SETTINGS.sheetUrl,
      webAppUrl: clampStr(d.webAppUrl, 500),
      autoSync: Boolean(d.autoSync),
      lastSyncAt: clampStr(d.lastSyncAt, 40),
    };
  } catch (err) {
    logFirestoreError(err, OperationType.GET, path);
    return { ...DEFAULT_GOOGLE_SHEET_SETTINGS };
  }
}

export async function saveGoogleSheetSettings(
  next: GoogleSheetSettings
): Promise<GoogleSheetSettings> {
  const sheetUrl = clampStr(next.sheetUrl, 500);
  const webAppUrl = clampStr(next.webAppUrl, 500);
  const autoSync = Boolean(next.autoSync);
  const lastSyncAt = clampStr(next.lastSyncAt, 40);

  if (sheetUrl && !/^https:\/\/docs\.google\.com\/spreadsheets\/.+/.test(sheetUrl)) {
    throw new Error(
      'Link Google Sheet harus berawalan https://docs.google.com/spreadsheets/...'
    );
  }
  if (webAppUrl && !/^https:\/\/script\.google\.com\/macros\/.+/.test(webAppUrl)) {
    throw new Error(
      'URL Web App Code.gs harus berawalan https://script.google.com/macros/...'
    );
  }

  const path = 'settings/google_sheet';
  try {
    await setDoc(doc(db, 'settings', 'google_sheet'), {
      sheetUrl,
      webAppUrl,
      autoSync,
      lastSyncAt,
      updatedAt: serverTimestamp(),
    });
    return { sheetUrl, webAppUrl, autoSync, lastSyncAt };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchFirestoreSnapshot(
  uid: string,
  roleOrIsAdmin: boolean | SystemRole
): Promise<AppDataSnapshot> {
  const isAdmin = roleOrIsAdmin === true || roleOrIsAdmin === 'admin';
  const isGuruOrSiswa = roleOrIsAdmin === 'guru' || roleOrIsAdmin === 'siswa';
  try {
    const [assetsSnap, loansSnap, assetLocksSnap, schedulesSnap, maintSnap, attSnap, usersSnap, invitesSnap] =
      await Promise.all([
        getDocs(query(collection(db, 'assets'), where('labScope', '==', 'smkn1sambeng'))),
        getDocs(
          isAdmin
            ? collection(db, 'loans')
            : query(collection(db, 'loans'), where('requesterId', '==', uid))
        ),
        getDocs(query(collection(db, 'asset_locks'), where('labScope', '==', 'smkn1sambeng'))),
        getDocs(query(collection(db, 'schedules'), where('labScope', '==', 'smkn1sambeng'))),
        isGuruOrSiswa
          ? Promise.resolve(null)
          : getDocs(
              isAdmin
                ? collection(db, 'maintenances')
                : query(collection(db, 'maintenances'), where('createdBy', '==', uid))
            ),
        isGuruOrSiswa
          ? Promise.resolve(null)
          : getDocs(
              isAdmin
                ? collection(db, 'attendances')
                : query(collection(db, 'attendances'), where('userId', '==', uid))
            ),
        isGuruOrSiswa
          ? Promise.resolve(null)
          : getDocs(
              isAdmin
                ? collection(db, 'users')
                : query(collection(db, 'users'), where('uid', '==', uid))
            ),
        isAdmin
          ? getDocs(query(collection(db, 'user_invites'), where('claimed', '==', false)))
          : Promise.resolve(null),
      ]);

    const assets = assetsSnap.docs
      .map((d) => mapAssetDoc(d.id, d.data()))
      .sort((a, b) => a.code.localeCompare(b.code));
    const loans = loansSnap.docs
      .map((d) => mapLoanDoc(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const assetLocks = assetLocksSnap.docs.map((d) => mapAssetLockDoc(d.id, d.data()));
    const schedules = schedulesSnap.docs
      .map((d) => mapScheduleDoc(d.id, d.data()))
      .sort((a, b) => `${b.date}${b.startTime}`.localeCompare(`${a.date}${a.startTime}`));
    const maintenances = maintSnap
      ? maintSnap.docs
          .map((d) => mapMaintenanceDoc(d.id, d.data()))
          .sort((a, b) => b.maintenanceDate.localeCompare(a.maintenanceDate))
      : [];
    const attendances = attSnap
      ? attSnap.docs
          .map((d) => mapAttendanceDoc(d.id, d.data()))
          .sort((a, b) => `${b.date}${b.checkInTime}`.localeCompare(`${a.date}${a.checkInTime}`))
      : [];
    const users = usersSnap
      ? usersSnap.docs
          .map((d) => mapUserProfileDoc(d.id, d.data()))
          .sort((a, b) => a.displayName.localeCompare(b.displayName))
      : [];
    const invites = invitesSnap
      ? invitesSnap.docs
          .map((d) => mapUserInviteDoc(d.id, d.data()))
          .sort((a, b) => a.displayName.localeCompare(b.displayName))
      : [];

    const snapshot = {
      assets,
      loans,
      assetLocks,
      schedules,
      maintenances,
      attendances,
      users,
      invites,
    };
    setCachedSnapshot(uid, snapshot);
    return snapshot;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'snapshot');
  }
}

async function reconcileAdminAssetLocks(loans: Loan[], currentLocks: AssetLock[]): Promise<void> {
  const activeLoanByAsset = new Map<string, Loan>();
  const loanById = new Map<string, Loan>();
  for (const loan of loans) {
    loanById.set(loan.id, loan);
    if (loan.status === 'Dipinjam' || loan.status === 'Disetujui') {
      const prev = activeLoanByAsset.get(loan.assetId);
      if (!prev || (prev.status === 'Disetujui' && loan.status === 'Dipinjam')) {
        activeLoanByAsset.set(loan.assetId, loan);
      }
    }
  }

  const lockByAsset = new Map<string, AssetLock>();
  for (const lock of currentLocks) {
    lockByAsset.set(lock.assetId, lock);
  }

  const batch = writeBatch(db);
  let opCount = 0;

  for (const [assetId, activeLoan] of activeLoanByAsset.entries()) {
    const existingLock = lockByAsset.get(assetId);
    const lockRef = doc(db, 'asset_locks', assetId);
    if (!existingLock) {
      batch.set(lockRef, {
        assetId,
        loanId: activeLoan.id,
        requesterId: activeLoan.requesterId,
        status: activeLoan.status === 'Dipinjam' ? 'Dipinjam' : 'Disetujui',
        labScope: 'smkn1sambeng',
        updatedAt: serverTimestamp(),
      });
      opCount += 1;
    } else if (
      existingLock.loanId === activeLoan.id &&
      (existingLock.status !== activeLoan.status ||
        existingLock.requesterId !== activeLoan.requesterId)
    ) {
      batch.update(lockRef, {
        requesterId: activeLoan.requesterId,
        status: activeLoan.status === 'Dipinjam' ? 'Dipinjam' : 'Disetujui',
        updatedAt: serverTimestamp(),
      });
      opCount += 1;
    }
  }

  for (const lock of currentLocks) {
    const linkedLoan = loanById.get(lock.loanId);
    if (!linkedLoan || (linkedLoan.status !== 'Disetujui' && linkedLoan.status !== 'Dipinjam')) {
      batch.delete(doc(db, 'asset_locks', lock.assetId));
      opCount += 1;
    }
  }

  if (opCount > 0) {
    await batch.commit();
  }
}

export function subscribeFirestoreSnapshot(
  uid: string,
  roleOrIsAdmin: boolean | SystemRole,
  onUpdate: (updater: (prev: AppDataSnapshot) => AppDataSnapshot) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const isAdmin = roleOrIsAdmin === true || roleOrIsAdmin === 'admin';
  const isGuruOrSiswa = roleOrIsAdmin === 'guru' || roleOrIsAdmin === 'siswa';
  const unsubs: Unsubscribe[] = [];
  let latestLoans: Loan[] = [];
  let latestLocks: AssetLock[] = [];
  let hasLoans = false;
  let hasLocks = false;
  let reconciling = false;
  let disposed = false;
  let pendingPatch: Partial<AppDataSnapshot> = {};
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleUpdate = (patch: Partial<AppDataSnapshot>) => {
    if (disposed) return;
    pendingPatch = { ...pendingPatch, ...patch };
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (disposed) return;
      const toApply = pendingPatch;
      pendingPatch = {};
      onUpdate((prev) => ({ ...prev, ...toApply }));
    }, 12);
  };

  const maybeReconcileLocks = () => {
    if (!isAdmin || !hasLoans || !hasLocks || reconciling) return;
    reconciling = true;
    void reconcileAdminAssetLocks(latestLoans, latestLocks)
      .catch(() => {
        // Non-fatal background lock sync
      })
      .finally(() => {
        reconciling = false;
      });
  };

  unsubs.push(
    onSnapshot(
      query(collection(db, 'assets'), where('labScope', '==', 'smkn1sambeng')),
      (snap) => {
        const assets = snap.docs
          .map((d) => mapAssetDoc(d.id, d.data()))
          .sort((a, b) => a.code.localeCompare(b.code));
        scheduleUpdate({ assets });
      },
      (err) => {
        if (!auth.currentUser) return;
        logFirestoreError(err, OperationType.LIST, 'assets');
        onError(err);
      }
    )
  );

  unsubs.push(
    onSnapshot(
      isAdmin
        ? collection(db, 'loans')
        : query(collection(db, 'loans'), where('requesterId', '==', uid)),
      (snap) => {
        const loans = snap.docs
          .map((d) => mapLoanDoc(d.id, d.data()))
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        latestLoans = loans;
        hasLoans = true;
        scheduleUpdate({ loans });
        maybeReconcileLocks();
      },
      (err) => {
        if (!auth.currentUser) return;
        logFirestoreError(err, OperationType.LIST, 'loans');
        onError(err);
      }
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'asset_locks'), where('labScope', '==', 'smkn1sambeng')),
      (snap) => {
        const assetLocks = snap.docs.map((d) => mapAssetLockDoc(d.id, d.data()));
        latestLocks = assetLocks;
        hasLocks = true;
        scheduleUpdate({ assetLocks });
        maybeReconcileLocks();
      },
      (err) => {
        if (!auth.currentUser) return;
        logFirestoreError(err, OperationType.LIST, 'asset_locks');
      }
    )
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'schedules'), where('labScope', '==', 'smkn1sambeng')),
      (snap) => {
        const schedules = snap.docs
          .map((d) => mapScheduleDoc(d.id, d.data()))
          .sort((a, b) => `${b.date}${b.startTime}`.localeCompare(`${a.date}${a.startTime}`));
        scheduleUpdate({ schedules });
      },
      (err) => {
        if (!auth.currentUser) return;
        logFirestoreError(err, OperationType.LIST, 'schedules');
        onError(err);
      }
    )
  );

  if (!isGuruOrSiswa) {
    unsubs.push(
      onSnapshot(
        isAdmin
          ? collection(db, 'maintenances')
          : query(collection(db, 'maintenances'), where('createdBy', '==', uid)),
        (snap) => {
          const maintenances = snap.docs
            .map((d) => mapMaintenanceDoc(d.id, d.data()))
            .sort((a, b) => b.maintenanceDate.localeCompare(a.maintenanceDate));
          scheduleUpdate({ maintenances });
        },
        (err) => {
          if (!auth.currentUser) return;
          logFirestoreError(err, OperationType.LIST, 'maintenances');
          onError(err);
        }
      )
    );

    unsubs.push(
      onSnapshot(
        isAdmin
          ? collection(db, 'attendances')
          : query(collection(db, 'attendances'), where('userId', '==', uid)),
        (snap) => {
          const attendances = snap.docs
            .map((d) => mapAttendanceDoc(d.id, d.data()))
            .sort((a, b) => `${b.date}${b.checkInTime}`.localeCompare(`${a.date}${a.checkInTime}`));
          scheduleUpdate({ attendances });
        },
        (err) => {
          if (!auth.currentUser) return;
          logFirestoreError(err, OperationType.LIST, 'attendances');
          onError(err);
        }
      )
    );

    unsubs.push(
      onSnapshot(
        isAdmin
          ? collection(db, 'users')
          : query(collection(db, 'users'), where('uid', '==', uid)),
        (snap) => {
          const users = snap.docs
            .map((d) => mapUserProfileDoc(d.id, d.data()))
            .sort((a, b) => a.displayName.localeCompare(b.displayName));
          scheduleUpdate({ users });
        },
        (err) => {
          if (!auth.currentUser) return;
          logFirestoreError(err, OperationType.LIST, 'users');
          onError(err);
        }
      )
    );
  }

  if (isAdmin) {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'user_invites'), where('claimed', '==', false)),
        (snap) => {
          const invites = snap.docs
            .map((d) => mapUserInviteDoc(d.id, d.data()))
            .sort((a, b) => a.displayName.localeCompare(b.displayName));
          scheduleUpdate({ invites });
        },
        (err) => {
          if (!auth.currentUser) return;
          logFirestoreError(err, OperationType.LIST, 'user_invites');
          onError(err);
        }
      )
    );
  }

  return () => {
    disposed = true;
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    for (const unsub of unsubs) {
      unsub();
    }
  };
}

export async function updateOwnProfile(payload: Record<string, unknown>): Promise<{
  passwordUpdated: boolean;
  profile: UserProfile;
  privateInfo: UserPrivateInfo;
}> {
  const user = requireCurrentUser();
  const uid = user.uid;
  const userDocRef = doc(db, 'users', uid);
  const privateDocRef = doc(db, 'users', uid, 'private', 'info');

  let existingSnap;
  try {
    existingSnap = await getDoc(userDocRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
  if (!existingSnap.exists()) {
    throw new Error('Profil pengguna tidak ditemukan.');
  }
  const current = mapUserProfileDoc(uid, existingSnap.data());

  const displayName = clampStr(payload.displayName, 80) || current.displayName;
  const username =
    payload.username !== undefined ? sanitizeUsername(payload.username) : current.username;
  const unit = payload.unit !== undefined ? clampStr(payload.unit, 60) : current.unit;
  const idNumber =
    payload.idNumber !== undefined ? clampStr(payload.idNumber, 40) : current.idNumber;
  const bio = payload.bio !== undefined ? clampStr(payload.bio, 240) : current.bio;

  const updateBody: Record<string, unknown> = {
    displayName,
    username,
    unit,
    idNumber,
    bio,
    updatedAt: serverTimestamp(),
  };

  if (
    ALLOWED_SELF_ROLES.has(current.role) &&
    typeof payload.role === 'string' &&
    ALLOWED_SELF_ROLES.has(payload.role as SystemRole)
  ) {
    updateBody.role = payload.role;
  }

  try {
    await updateDoc(userDocRef, updateBody);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }

  const privSnap = await getDoc(privateDocRef);
  const existingPriv = privSnap.exists()
    ? mapUserPrivateDoc(uid, privSnap.data())
    : { uid, email: (user.email || '').toLowerCase(), phone: '', updatedAt: '' };
  const email =
    payload.email !== undefined ? clampStr(payload.email, 120).toLowerCase() : existingPriv.email;
  const phone = payload.phone !== undefined ? clampStr(payload.phone, 30) : existingPriv.phone;

  try {
    await setDoc(privateDocRef, {
      uid,
      email,
      phone,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/private/info`);
  }

  let passwordUpdated = false;
  const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
  if (newPassword) {
    const authEmail = (user.email || email || '').trim().toLowerCase();
    if (!authEmail) {
      throw new Error('Akun ini belum memiliki alamat email untuk login kata sandi.');
    }
    const authNewPassword = await toFirebaseAuthPassword(newPassword);
    const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
    if (hasPasswordProvider) {
      await updatePassword(user, authNewPassword);
    } else {
      const cred = EmailAuthProvider.credential(authEmail, authNewPassword);
      await linkWithCredential(user, cred);
    }

    const activeUsername = sanitizeUsername(username || current.username || authEmail.split('@')[0]);
    if (activeUsername) {
      if (current.username && current.username !== activeUsername) {
        const oldRef = doc(db, 'username_auth', current.username);
        const oldSnap = await getDoc(oldRef);
        if (oldSnap.exists() && oldSnap.data().uid === uid) {
          await deleteDoc(oldRef).catch(() => {});
        }
      }
      await upsertUsernameEnvelope(uid, activeUsername, newPassword, authEmail);
    }
    passwordUpdated = true;
  }

  const [updatedUserSnap, updatedPrivSnap] = await Promise.all([
    getDoc(userDocRef),
    getDoc(privateDocRef),
  ]);

  const updatedProfile = mapUserProfileDoc(uid, updatedUserSnap.data() ?? {});
  const updatedPrivate = mapUserPrivateDoc(uid, updatedPrivSnap.data() ?? {});
  setCachedSession(uid, updatedProfile, updatedPrivate);
  return {
    passwordUpdated,
    profile: updatedProfile,
    privateInfo: updatedPrivate,
  };
}

export async function handleFirebaseApiRequest<T>(
  path: string,
  method: string,
  body: Record<string, unknown>
): Promise<T> {
  const m = method.toUpperCase();
  const user = requireCurrentUser();
  const uid = user.uid;
  const role = await getCurrentUserRole(uid);
  const isAdmin = role === 'admin';

  // --- ASSETS ---
  if (path === '/api/assets' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menambah aset.');
    const code = clampStr(body.code, 50);
    const name = clampStr(body.name, 100);
    const category = String(body.category || 'Komputer') as AssetCategory;
    const brand = clampStr(body.brand, 80);
    const condition = String(body.condition || 'Baik') as AssetCondition;
    const location = clampStr(body.location, 100);
    const fundingSource = clampStr(body.fundingSource, 80);
    const procurementYear = Math.min(
      2100,
      Math.max(1990, Math.round(Number(body.procurementYear) || 2026))
    );
    const nextMaintenanceDate = clampStr(body.nextMaintenanceDate, 20);

    if (
      !code ||
      !name ||
      !brand ||
      !location ||
      !ALLOWED_ASSET_CATEGORIES.has(category) ||
      !ALLOWED_ASSET_CONDITIONS.has(condition)
    ) {
      throw new Error('Data aset belum lengkap atau tidak valid.');
    }

    try {
      const ref = await addDoc(collection(db, 'assets'), {
        code,
        name,
        category,
        brand,
        condition,
        location,
        fundingSource,
        procurementYear,
        nextMaintenanceDate,
        labScope: 'smkn1sambeng',
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: ref.id } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'assets');
    }
  }

  if (path === '/api/assets/seed-samples' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat memuat contoh aset.');
    const samples = [
      {
        code: 'LAB-PC-001',
        name: 'Komputer Praktik 01',
        category: 'Komputer',
        brand: 'Lenovo',
        condition: 'Baik',
        location: 'Lab Komputer Akuntansi',
        fundingSource: 'BOS',
        procurementYear: 2024,
        nextMaintenanceDate: '',
      },
      {
        code: 'LAB-MON-001',
        name: 'Monitor 01',
        category: 'Monitor',
        brand: 'AOC',
        condition: 'Baik',
        location: 'Lab Komputer Akuntansi',
        fundingSource: 'BOS',
        procurementYear: 2024,
        nextMaintenanceDate: '',
      },
      {
        code: 'LAB-PRN-001',
        name: 'Printer Laboratorium',
        category: 'Printer',
        brand: 'Epson',
        condition: 'Perlu perawatan',
        location: 'Ruang Teknisi',
        fundingSource: 'APBD',
        procurementYear: 2023,
        nextMaintenanceDate: '',
      },
      {
        code: '01.03.010102',
        name: 'Laptop',
        category: 'Komputer',
        brand: 'Acer',
        condition: 'Baik',
        location: 'Lab Akuntansi',
        fundingSource: 'BOS',
        procurementYear: 2025,
        nextMaintenanceDate: '',
      },
    ];
    try {
      const batch = writeBatch(db);
      for (const s of samples) {
        const ref = doc(collection(db, 'assets'));
        batch.set(ref, {
          ...s,
          labScope: 'smkn1sambeng',
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'assets');
    }
  }

  if (path === '/api/assets/import' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mengimpor aset.');
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      throw new Error('Tidak ada baris aset yang akan diimpor.');
    }
    if (rawItems.length > 100) {
      throw new Error('Maksimal 100 aset per sekali impor.');
    }

    const sanitized = rawItems.map((raw, idx) => {
      const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const code = clampStr(item.code, 50);
      const name = clampStr(item.name, 100);
      const categoryRaw = String(item.category || 'Komputer').trim() as AssetCategory;
      const category = ALLOWED_ASSET_CATEGORIES.has(categoryRaw) ? categoryRaw : 'Lainnya';
      const brand = clampStr(item.brand, 80) || '-';
      const condRaw = String(item.condition || 'Baik').trim() as AssetCondition;
      const condition = ALLOWED_ASSET_CONDITIONS.has(condRaw) ? condRaw : 'Baik';
      const location = clampStr(item.location, 100) || 'Lab Komputer';
      const fundingSource = clampStr(item.fundingSource, 80);
      const procurementYear = Math.min(
        2100,
        Math.max(1990, Math.round(Number(item.procurementYear) || new Date().getFullYear()))
      );
      const nextMaintenanceDate = clampStr(item.nextMaintenanceDate, 20);

      if (!code || !name) {
        throw new Error(`Baris ${idx + 1}: Kode dan Nama aset wajib diisi.`);
      }

      return {
        code,
        name,
        category,
        brand,
        condition,
        location,
        fundingSource,
        procurementYear,
        nextMaintenanceDate,
      };
    });

    try {
      const batch = writeBatch(db);
      for (const s of sanitized) {
        const ref = doc(collection(db, 'assets'));
        batch.set(ref, {
          ...s,
          labScope: 'smkn1sambeng',
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      return { ok: true, count: sanitized.length } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'assets');
    }
  }

  if (path.startsWith('/api/assets/') && m === 'PUT') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mengubah aset.');
    const id = path.slice('/api/assets/'.length);
    const code = clampStr(body.code, 50);
    const name = clampStr(body.name, 100);
    const category = String(body.category || 'Komputer') as AssetCategory;
    const brand = clampStr(body.brand, 80);
    const condition = String(body.condition || 'Baik') as AssetCondition;
    const location = clampStr(body.location, 100);
    if (
      !code ||
      !name ||
      !brand ||
      !location ||
      !ALLOWED_ASSET_CATEGORIES.has(category) ||
      !ALLOWED_ASSET_CONDITIONS.has(condition)
    ) {
      throw new Error('Data aset tidak valid.');
    }
    try {
      await updateDoc(doc(db, 'assets', id), {
        code,
        name,
        category,
        brand,
        condition,
        location,
        fundingSource: clampStr(body.fundingSource, 80),
        procurementYear: Math.min(
          2100,
          Math.max(1990, Math.round(Number(body.procurementYear) || 2026))
        ),
        nextMaintenanceDate: clampStr(body.nextMaintenanceDate, 20),
        updatedAt: serverTimestamp(),
      });
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `assets/${id}`);
    }
  }

  if (path.startsWith('/api/assets/') && m === 'DELETE') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menghapus aset.');
    const id = path.slice('/api/assets/'.length);
    try {
      const lockRef = doc(db, 'asset_locks', id);
      const lockSnap = await getDoc(lockRef);
      const batch = writeBatch(db);
      batch.delete(doc(db, 'assets', id));
      if (lockSnap.exists()) {
        batch.delete(lockRef);
      }
      await batch.commit();
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `assets/${id}`);
    }
  }

  // --- LOANS ---
  if (path === '/api/loans' && m === 'POST') {
    const assetId = clampStr(body.assetId, 128);
    let assetSnap;
    let lockSnap;
    try {
      [assetSnap, lockSnap] = await Promise.all([
        getDoc(doc(db, 'assets', assetId)),
        getDoc(doc(db, 'asset_locks', assetId)),
      ]);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `assets/${assetId}`);
    }
    if (!assetSnap.exists()) {
      throw new Error('Aset yang dipilih tidak ditemukan.');
    }
    if (lockSnap.exists()) {
      throw new Error(
        'Perangkat ini sudah disetujui atau sedang dipinjam oleh pengguna lain dan belum dikembalikan.'
      );
    }
    if (isAdmin) {
      const activeLoansSnap = await getDocs(
        query(collection(db, 'loans'), where('assetId', '==', assetId))
      );
      const existingActive = activeLoansSnap.docs.find((d) => {
        const st = String(d.data().status ?? '');
        return st === 'Disetujui' || st === 'Dipinjam';
      });
      if (existingActive) {
        throw new Error(
          'Perangkat ini sudah disetujui atau sedang dipinjam oleh pengguna lain dan belum dikembalikan.'
        );
      }
    }
    const assetData = assetSnap.data();

    const borrowerName = clampStr(body.borrowerName, 80);
    const borrowerRole = (
      role === 'guru' ? 'Guru' : String(body.borrowerRole || 'Guru')
    ) as PersonRole;
    const unit = clampStr(body.unit, 60);
    const borrowDate = clampStr(body.borrowDate, 20);
    const returnDate = clampStr(body.returnDate, 20);
    const lessonPeriod = clampStr(body.lessonPeriod, 40);
    const borrowTime = clampStr(body.borrowTime, 10);
    const returnTime = clampStr(body.returnTime, 10);
    const purpose = clampStr(body.purpose, 240);
    const notes = clampStr(body.notes, 240);

    if (
      !borrowerName ||
      !unit ||
      !borrowDate ||
      !returnDate ||
      !lessonPeriod ||
      !borrowTime ||
      !returnTime ||
      !purpose ||
      !ALLOWED_PERSON_ROLES.has(borrowerRole)
    ) {
      throw new Error('Data peminjaman belum lengkap.');
    }

    try {
      const ref = await addDoc(collection(db, 'loans'), {
        assetId,
        assetCode: clampStr(assetData.code, 50),
        assetName: clampStr(assetData.name, 100),
        requesterId: uid,
        borrowerName,
        borrowerRole,
        unit,
        borrowDate,
        returnDate,
        lessonPeriod,
        borrowTime,
        returnTime,
        purpose,
        status: 'Menunggu',
        notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: ref.id } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'loans');
    }
  }

  if (path.startsWith('/api/loans/') && m === 'PUT') {
    const id = path.slice('/api/loans/'.length);
    const loanRef = doc(db, 'loans', id);
    let existingSnap;
    try {
      existingSnap = await getDoc(loanRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `loans/${id}`);
    }
    if (!existingSnap.exists()) throw new Error('Data peminjaman tidak ditemukan.');
    const existing = existingSnap.data();
    const existingAssetId = String(existing.assetId ?? '');
    const lockRef = doc(db, 'asset_locks', existingAssetId);
    const lockSnap = existingAssetId ? await getDoc(lockRef) : null;

    let updatePayload: Record<string, unknown>;
    let targetLockAction: 'upsert' | 'delete' | 'none' = 'none';
    let targetLockStatus: 'Disetujui' | 'Dipinjam' = 'Disetujui';

    if (isAdmin) {
      const status = String(body.status || existing.status) as LoanStatus;
      if (!ALLOWED_LOAN_STATUSES.has(status)) {
        throw new Error('Status peminjaman tidak valid.');
      }
      if (status === 'Disetujui' || status === 'Dipinjam') {
        if (lockSnap?.exists() && String(lockSnap.data()?.loanId ?? '') !== id) {
          throw new Error(
            'Perangkat ini sudah disetujui atau sedang dipinjam pada pengajuan lain dan belum dikembalikan.'
          );
        }
        const activeSnap = await getDocs(
          query(collection(db, 'loans'), where('assetId', '==', existingAssetId))
        );
        const conflicting = activeSnap.docs.find((d) => {
          if (d.id === id) return false;
          const st = String(d.data().status ?? '');
          return st === 'Disetujui' || st === 'Dipinjam';
        });
        if (conflicting) {
          const cData = conflicting.data();
          throw new Error(
            `Perangkat ini sudah ${String(cData.status).toLowerCase()} oleh ${String(cData.borrowerName || 'peminjam lain')} dan belum dikembalikan.`
          );
        }
        targetLockAction = 'upsert';
        targetLockStatus = status;
      } else {
        targetLockAction = 'delete';
      }
      updatePayload = {
        status,
        notes: body.notes !== undefined ? clampStr(body.notes, 240) : String(existing.notes ?? ''),
        returnDate: clampStr(body.returnDate, 20) || String(existing.returnDate ?? ''),
        updatedAt: serverTimestamp(),
      };
    } else {
      if (existing.requesterId !== uid) {
        throw new Error('Anda tidak memiliki izin mengubah peminjaman ini.');
      }
      if (
        (existing.status === 'Dipinjam' || existing.status === 'Disetujui') &&
        body.status === 'Dikembalikan'
      ) {
        const scannedBarcode = clampStr(body.scannedAdminBarcode, 120).toLowerCase();
        const expectedId = id.toLowerCase();
        const expectedRef = id.slice(0, 10).toLowerCase();
        if (!scannedBarcode || (scannedBarcode !== expectedId && scannedBarcode !== expectedRef)) {
          throw new Error('Pengembalian wajib memindai barcode peminjaman dari Admin.');
        }
        updatePayload = {
          status: 'Dikembalikan',
          returnDate: clampStr(body.returnDate, 20) || String(existing.returnDate),
          notes: body.notes !== undefined ? clampStr(body.notes, 240) : String(existing.notes ?? ''),
          updatedAt: serverTimestamp(),
        };
        targetLockAction = 'delete';
      } else {
        if (existing.status !== 'Menunggu') {
          throw new Error('Peminjaman yang sudah diproses tidak dapat diubah.');
        }
        updatePayload = {
          borrowDate: clampStr(body.borrowDate, 20) || String(existing.borrowDate),
          returnDate: clampStr(body.returnDate, 20) || String(existing.returnDate),
          lessonPeriod: clampStr(body.lessonPeriod, 40) || String(existing.lessonPeriod ?? ''),
          borrowTime: clampStr(body.borrowTime, 10) || String(existing.borrowTime ?? ''),
          returnTime: clampStr(body.returnTime, 10) || String(existing.returnTime ?? ''),
          purpose: clampStr(body.purpose, 240) || String(existing.purpose),
          notes: body.notes !== undefined ? clampStr(body.notes, 240) : String(existing.notes ?? ''),
          updatedAt: serverTimestamp(),
        };
      }
    }

    try {
      if (targetLockAction === 'none') {
        await updateDoc(loanRef, updatePayload);
      } else {
        const batch = writeBatch(db);
        batch.update(loanRef, updatePayload);
        if (targetLockAction === 'upsert' && existingAssetId) {
          if (!lockSnap?.exists()) {
            batch.set(lockRef, {
              assetId: existingAssetId,
              loanId: id,
              requesterId: String(existing.requesterId ?? ''),
              status: targetLockStatus,
              labScope: 'smkn1sambeng',
              updatedAt: serverTimestamp(),
            });
          } else if (
            lockSnap.data()?.status !== targetLockStatus ||
            lockSnap.data()?.requesterId !== existing.requesterId
          ) {
            batch.update(lockRef, {
              requesterId: String(existing.requesterId ?? ''),
              status: targetLockStatus,
              updatedAt: serverTimestamp(),
            });
          }
        } else if (
          targetLockAction === 'delete' &&
          lockSnap?.exists() &&
          String(lockSnap.data()?.loanId ?? '') === id
        ) {
          batch.delete(lockRef);
        }
        await batch.commit();
      }
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `loans/${id}`);
    }
  }

  if (path.startsWith('/api/loans/') && m === 'DELETE') {
    const id = path.slice('/api/loans/'.length);
    const loanRef = doc(db, 'loans', id);
    try {
      const loanSnap = await getDoc(loanRef);
      if (isAdmin && loanSnap.exists()) {
        const assetId = String(loanSnap.data().assetId ?? '');
        const lockRef = doc(db, 'asset_locks', assetId);
        const lockSnap = assetId ? await getDoc(lockRef) : null;
        const batch = writeBatch(db);
        batch.delete(loanRef);
        if (lockSnap?.exists() && String(lockSnap.data()?.loanId ?? '') === id) {
          batch.delete(lockRef);
        }
        await batch.commit();
      } else {
        await deleteDoc(loanRef);
      }
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `loans/${id}`);
    }
  }

  // --- SCHEDULES ---
  if (path === '/api/schedules' && m === 'POST') {
    const venue = String(body.venue || 'Aula') as ScheduleVenue;
    const date = clampStr(body.date, 20);
    const rawEndDate = clampStr(body.endDate, 20);
    const endDate = rawEndDate && rawEndDate >= date ? rawEndDate : date;
    const startTime = clampStr(body.startTime, 10);
    const endTime = clampStr(body.endTime, 10);
    const lessonPeriod = clampStr(body.lessonPeriod, 40);
    const activity = clampStr(body.activity, 120);
    const setupType = clampStr(body.setupType, 60);
    const participantCount = Math.max(0, Math.min(2000, Number(body.participantCount) || 0));
    const equipmentNeeds = clampStr(body.equipmentNeeds, 240);
    const notes = clampStr(body.notes, 300);
    const requesterName = clampStr(body.requesterName, 80);
    const requesterRole = String(body.requesterRole || 'Guru') as PersonRole;
    const unit = clampStr(body.unit, 60);

    if (
      !ALLOWED_SCHEDULE_VENUES.has(venue) ||
      !date ||
      !startTime ||
      !endTime ||
      !activity ||
      !requesterName ||
      !unit ||
      !ALLOWED_PERSON_ROLES.has(requesterRole)
    ) {
      throw new Error('Data jadwal peminjaman ruangan belum lengkap.');
    }

    const rawSeries = Array.isArray(body.recurrenceDates) ? body.recurrenceDates : [];
    const seriesItems = rawSeries
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const rec = item as Record<string, unknown>;
        const d = clampStr(rec.date, 20);
        const ed = clampStr(rec.endDate, 20);
        if (!d) return null;
        return { date: d, endDate: ed && ed >= d ? ed : d };
      })
      .filter((x): x is { date: string; endDate: string } => x !== null)
      .slice(0, 12);

    try {
      if (seriesItems.length > 1) {
        const batch = writeBatch(db);
        let firstId = '';
        for (const slot of seriesItems) {
          const docRef = doc(collection(db, 'schedules'));
          if (!firstId) firstId = docRef.id;
          batch.set(docRef, {
            venue,
            date: slot.date,
            endDate: slot.endDate,
            startTime,
            endTime,
            lessonPeriod,
            activity,
            setupType,
            participantCount,
            equipmentNeeds,
            notes,
            adminNotes: '',
            requesterId: uid,
            requesterName,
            requesterRole,
            unit,
            status: 'Menunggu',
            labScope: 'smkn1sambeng',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        return { id: firstId, count: seriesItems.length } as T;
      }

      const ref = await addDoc(collection(db, 'schedules'), {
        venue,
        date,
        endDate,
        startTime,
        endTime,
        lessonPeriod,
        activity,
        setupType,
        participantCount,
        equipmentNeeds,
        notes,
        adminNotes: '',
        requesterId: uid,
        requesterName,
        requesterRole,
        unit,
        status: 'Menunggu',
        labScope: 'smkn1sambeng',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: ref.id, count: 1 } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'schedules');
    }
  }

  if (path.startsWith('/api/schedules/') && m === 'PUT') {
    const id = path.slice('/api/schedules/'.length);
    const schRef = doc(db, 'schedules', id);
    let existingSnap;
    try {
      existingSnap = await getDoc(schRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `schedules/${id}`);
    }
    if (!existingSnap.exists()) throw new Error('Jadwal tidak ditemukan.');
    const existing = existingSnap.data();
    const existingVenue = ALLOWED_SCHEDULE_VENUES.has(existing.venue as ScheduleVenue)
      ? (existing.venue as ScheduleVenue)
      : 'Aula';
    const nextVenue =
      body.venue !== undefined ? (String(body.venue) as ScheduleVenue) : existingVenue;
    if (!ALLOWED_SCHEDULE_VENUES.has(nextVenue)) {
      throw new Error('Pilihan ruangan tidak valid (harus Aula atau Multimedia).');
    }

    const nextDate = clampStr(body.date, 20) || String(existing.date);
    const rawNextEndDate =
      body.endDate !== undefined ? clampStr(body.endDate, 20) : String(existing.endDate || '');
    const nextEndDate = rawNextEndDate && rawNextEndDate >= nextDate ? rawNextEndDate : nextDate;

    const nextLessonPeriod =
      body.lessonPeriod !== undefined
        ? clampStr(body.lessonPeriod, 40)
        : String(existing.lessonPeriod || '');
    const nextSetupType =
      body.setupType !== undefined
        ? clampStr(body.setupType, 60)
        : String(existing.setupType || '');
    const nextParticipantCount =
      body.participantCount !== undefined
        ? Math.max(0, Math.min(2000, Number(body.participantCount) || 0))
        : Math.max(0, Number(existing.participantCount || 0) || 0);
    const nextEquipmentNeeds =
      body.equipmentNeeds !== undefined
        ? clampStr(body.equipmentNeeds, 240)
        : String(existing.equipmentNeeds || '');
    const nextNotes =
      body.notes !== undefined ? clampStr(body.notes, 300) : String(existing.notes || '');

    let updatePayload: Record<string, unknown>;
    if (isAdmin) {
      const status = String(body.status || existing.status) as ScheduleStatus;
      if (!ALLOWED_SCHEDULE_STATUSES.has(status)) throw new Error('Status jadwal tidak valid.');
      const nextAdminNotes =
        body.adminNotes !== undefined
          ? clampStr(body.adminNotes, 300)
          : String(existing.adminNotes || '');
      updatePayload = {
        venue: nextVenue,
        status,
        date: nextDate,
        endDate: nextEndDate,
        startTime: clampStr(body.startTime, 10) || String(existing.startTime),
        endTime: clampStr(body.endTime, 10) || String(existing.endTime),
        lessonPeriod: nextLessonPeriod,
        activity: clampStr(body.activity, 120) || String(existing.activity),
        setupType: nextSetupType,
        participantCount: nextParticipantCount,
        equipmentNeeds: nextEquipmentNeeds,
        notes: nextNotes,
        adminNotes: nextAdminNotes,
        unit: clampStr(body.unit, 60) || String(existing.unit),
        updatedAt: serverTimestamp(),
      };
    } else {
      if (existing.requesterId !== uid) {
        throw new Error('Anda tidak memiliki izin mengubah jadwal ini.');
      }
      if (existing.status !== 'Menunggu') {
        throw new Error('Jadwal yang sudah diproses tidak dapat diubah.');
      }
      updatePayload = {
        venue: nextVenue,
        date: nextDate,
        endDate: nextEndDate,
        startTime: clampStr(body.startTime, 10) || String(existing.startTime),
        endTime: clampStr(body.endTime, 10) || String(existing.endTime),
        lessonPeriod: nextLessonPeriod,
        activity: clampStr(body.activity, 120) || String(existing.activity),
        setupType: nextSetupType,
        participantCount: nextParticipantCount,
        equipmentNeeds: nextEquipmentNeeds,
        notes: nextNotes,
        unit: clampStr(body.unit, 60) || String(existing.unit),
        updatedAt: serverTimestamp(),
      };
    }

    try {
      await updateDoc(schRef, updatePayload);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `schedules/${id}`);
    }
  }

  if (path.startsWith('/api/schedules/') && m === 'DELETE') {
    const id = path.slice('/api/schedules/'.length);
    try {
      await deleteDoc(doc(db, 'schedules', id));
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `schedules/${id}`);
    }
  }

  // --- MAINTENANCES ---
  if (path === '/api/maintenances' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mencatat perawatan.');
    const assetId = clampStr(body.assetId, 128);
    const assetSnap = await getDoc(doc(db, 'assets', assetId));
    if (!assetSnap.exists()) throw new Error('Aset tidak ditemukan.');
    const assetData = assetSnap.data();

    const issue = clampStr(body.issue, 240);
    const actionTaken = clampStr(body.actionTaken, 240);
    const technicianName = clampStr(body.technicianName, 80);
    const maintenanceDate = clampStr(body.maintenanceDate, 20);
    const status = String(body.status || 'Dijadwalkan') as MaintenanceStatus;
    const resultingCondition = String(body.resultingCondition || 'Baik') as AssetCondition;

    if (
      !issue ||
      !technicianName ||
      !maintenanceDate ||
      !ALLOWED_MAINTENANCE_STATUSES.has(status) ||
      !ALLOWED_ASSET_CONDITIONS.has(resultingCondition)
    ) {
      throw new Error('Data perawatan belum lengkap.');
    }

    try {
      const ref = await addDoc(collection(db, 'maintenances'), {
        assetId,
        assetCode: clampStr(assetData.code, 50),
        assetName: clampStr(assetData.name, 100),
        issue,
        actionTaken,
        technicianName,
        maintenanceDate,
        status,
        resultingCondition,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (body.syncAssetCondition) {
        await updateDoc(doc(db, 'assets', assetId), {
          condition: resultingCondition,
          updatedAt: serverTimestamp(),
        });
      }
      return { id: ref.id } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'maintenances');
    }
  }

  if (path.startsWith('/api/maintenances/') && m === 'PUT') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat memperbarui perawatan.');
    const id = path.slice('/api/maintenances/'.length);
    const maintRef = doc(db, 'maintenances', id);
    const existingSnap = await getDoc(maintRef);
    if (!existingSnap.exists()) throw new Error('Catatan perawatan tidak ditemukan.');
    const existing = existingSnap.data();

    const issue = clampStr(body.issue, 240) || String(existing.issue);
    const actionTaken =
      body.actionTaken !== undefined
        ? clampStr(body.actionTaken, 240)
        : String(existing.actionTaken ?? '');
    const technicianName = clampStr(body.technicianName, 80) || String(existing.technicianName);
    const maintenanceDate = clampStr(body.maintenanceDate, 20) || String(existing.maintenanceDate);
    const status = String(body.status || existing.status) as MaintenanceStatus;
    const resultingCondition = String(
      body.resultingCondition || existing.resultingCondition
    ) as AssetCondition;

    if (
      !ALLOWED_MAINTENANCE_STATUSES.has(status) ||
      !ALLOWED_ASSET_CONDITIONS.has(resultingCondition)
    ) {
      throw new Error('Status atau kondisi hasil tidak valid.');
    }

    try {
      await updateDoc(maintRef, {
        issue,
        actionTaken,
        technicianName,
        maintenanceDate,
        status,
        resultingCondition,
        updatedAt: serverTimestamp(),
      });

      if (body.syncAssetCondition && typeof existing.assetId === 'string' && existing.assetId) {
        const assetRef = doc(db, 'assets', existing.assetId);
        const assetSnap = await getDoc(assetRef);
        if (assetSnap.exists()) {
          await updateDoc(assetRef, {
            condition: resultingCondition,
            updatedAt: serverTimestamp(),
          });
        }
      }
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `maintenances/${id}`);
    }
  }

  if (path.startsWith('/api/maintenances/') && m === 'DELETE') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menghapus perawatan.');
    const id = path.slice('/api/maintenances/'.length);
    try {
      await deleteDoc(doc(db, 'maintenances', id));
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `maintenances/${id}`);
    }
  }

  // --- ATTENDANCES ---
  if (path === '/api/attendances' && m === 'POST') {
    const date = clampStr(body.date, 20);
    const checkInTime = clampStr(body.checkInTime, 10);
    const checkOutTime = clampStr(body.checkOutTime, 10);
    const visitorName = clampStr(body.visitorName, 80);
    const visitorRole = String(body.visitorRole || 'Guru') as PersonRole;
    const unit = clampStr(body.unit, 60);
    const activity = clampStr(body.activity, 120);
    const workstation = clampStr(body.workstation, 40);
    const notes = clampStr(body.notes, 200);

    if (
      !date ||
      !checkInTime ||
      !visitorName ||
      !unit ||
      !activity ||
      !ALLOWED_PERSON_ROLES.has(visitorRole)
    ) {
      throw new Error('Data absensi belum lengkap.');
    }

    try {
      const ref = await addDoc(collection(db, 'attendances'), {
        userId: uid,
        date,
        checkInTime,
        checkOutTime,
        visitorName,
        visitorRole,
        unit,
        activity,
        workstation,
        notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: ref.id } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'attendances');
    }
  }

  if (path.startsWith('/api/attendances/') && m === 'PUT') {
    const id = path.slice('/api/attendances/'.length);
    const attRef = doc(db, 'attendances', id);
    let existingSnap;
    try {
      existingSnap = await getDoc(attRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `attendances/${id}`);
    }
    if (!existingSnap.exists()) throw new Error('Catatan absensi tidak ditemukan.');
    const existing = existingSnap.data();

    let updatePayload: Record<string, unknown>;
    if (isAdmin) {
      updatePayload = {
        checkOutTime:
          body.checkOutTime !== undefined
            ? clampStr(body.checkOutTime, 10)
            : String(existing.checkOutTime ?? ''),
        workstation:
          body.workstation !== undefined
            ? clampStr(body.workstation, 40)
            : String(existing.workstation ?? ''),
        notes: body.notes !== undefined ? clampStr(body.notes, 200) : String(existing.notes ?? ''),
        activity: clampStr(body.activity, 120) || String(existing.activity),
        updatedAt: serverTimestamp(),
      };
    } else {
      if (existing.userId !== uid) {
        throw new Error('Anda tidak memiliki izin mengubah absensi ini.');
      }
      if (existing.checkOutTime) {
        throw new Error('Absensi keluar sudah tercatat.');
      }
      const checkOutTime = clampStr(body.checkOutTime, 10);
      if (!checkOutTime) {
        throw new Error('Waktu keluar wajib diisi.');
      }
      updatePayload = {
        checkOutTime,
        notes: body.notes !== undefined ? clampStr(body.notes, 200) : String(existing.notes ?? ''),
        updatedAt: serverTimestamp(),
      };
    }

    try {
      await updateDoc(attRef, updatePayload);
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendances/${id}`);
    }
  }

  if (path.startsWith('/api/attendances/') && m === 'DELETE') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menghapus absensi.');
    const id = path.slice('/api/attendances/'.length);
    try {
      await deleteDoc(doc(db, 'attendances', id));
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `attendances/${id}`);
    }
  }

  // --- USERS & INVITES ---
  if (path === '/api/users/import' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mengimpor pengguna.');
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      throw new Error('Tidak ada data user yang akan diimpor.');
    }
    if (rawItems.length > 100) {
      throw new Error('Maksimal 100 user per sekali impor.');
    }

    const defaultRoleRaw = String(body.defaultRole || 'siswa') as SystemRole;
    const defaultRole: SystemRole = ALLOWED_ROLES.has(defaultRoleRaw) ? defaultRoleRaw : 'siswa';
    const defaultUnit = clampStr(body.defaultUnit, 60);
    const defaultActive = body.active !== false;

    const errors: string[] = [];
    const seenUsernames = new Set<string>();
    const candidates: Array<{
      rowNum: number;
      displayName: string;
      nisn: string;
      nis: string;
      birthPlace: string;
      birthDate: string;
      username: string;
      password: string;
      role: SystemRole;
      unit: string;
      idNumber: string;
    }> = [];

    rawItems.forEach((raw, idx) => {
      const rowNum = idx + 1;
      const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const displayName = clampStr(item.displayName, 80);
      const nisn = clampStr(item.nisn, 30);
      const nis = clampStr(item.nis, 30);
      const birthPlace = clampStr(item.birthPlace, 60);
      const birthDate = clampStr(item.birthDate, 20);
      const username = sanitizeUsername(item.username);
      const password = typeof item.password === 'string' ? item.password.trim() : '';
      const rawRole = String(item.role || '').trim().toLowerCase() as SystemRole;
      const itemRole: SystemRole = ALLOWED_ROLES.has(rawRole) ? rawRole : defaultRole;
      const unit = clampStr(item.unit, 60) || defaultUnit;
      const idNumber = clampStr(item.idNumber, 40) || nis || nisn;

      if (!displayName) {
        errors.push(`Baris ${rowNum}: Nama lengkap wajib diisi.`);
        return;
      }
      if (!username) {
        errors.push(`Baris ${rowNum} (${displayName}): Username tidak valid atau kosong.`);
        return;
      }
      if (!password) {
        errors.push(`Baris ${rowNum} (${displayName}): Password wajib diisi.`);
        return;
      }
      if (seenUsernames.has(username)) {
        errors.push(`Baris ${rowNum} (${displayName}): Username "${username}" duplikat di daftar impor.`);
        return;
      }
      seenUsernames.add(username);
      candidates.push({
        rowNum,
        displayName,
        nisn,
        nis,
        birthPlace,
        birthDate,
        username,
        password,
        role: itemRole,
        unit,
        idNumber,
      });
    });

    if (candidates.length === 0) {
      throw new Error(errors[0] || 'Semua baris impor tidak valid.');
    }

    // Check existing username_auth docs in parallel chunks so duplicate usernames are skipped before Auth creation
    const existingUsernameFlags = await Promise.all(
      candidates.map(async (c) => {
        try {
          const snap = await getDoc(doc(db, 'username_auth', c.username));
          return snap.exists();
        } catch {
          return false;
        }
      })
    );

    const readyCandidates = candidates.filter((c, i) => {
      if (existingUsernameFlags[i]) {
        errors.push(`Baris ${c.rowNum} (${c.displayName}): Username "@${c.username}" sudah terdaftar.`);
        return false;
      }
      return true;
    });

    if (readyCandidates.length === 0) {
      return {
        ok: false,
        importedCount: 0,
        skippedCount: rawItems.length,
        errors,
      } as T;
    }

    let importedCount = 0;
    const secondaryAuth = getSecondaryAuth();
    try {
      for (const c of readyCandidates) {
        const authEmail = `${c.username}@sipalak.smkn1sambeng.local`;
        try {
          const authPassword = await toFirebaseAuthPassword(c.password);
          let newUid = '';
          try {
            const cred = await createUserWithEmailAndPassword(
              secondaryAuth,
              authEmail,
              authPassword
            );
            newUid = cred.user.uid;
          } catch (authErr) {
            const authCode = (authErr as { code?: string })?.code;
            if (authCode === 'auth/email-already-in-use') {
              try {
                const existingCred = await signInWithEmailAndPassword(
                  secondaryAuth,
                  authEmail,
                  authPassword
                );
                const existingUserSnap = await getDoc(doc(db, 'users', existingCred.user.uid));
                if (!existingUserSnap.exists()) {
                  newUid = existingCred.user.uid;
                } else {
                  throw authErr;
                }
              } catch {
                throw authErr;
              }
            } else {
              throw authErr;
            }
          }

          const encrypted = await encryptEmailEnvelope(c.username, c.password, authEmail);
          const batch = writeBatch(db);

          batch.set(doc(db, 'users', newUid), {
            uid: newUid,
            displayName: c.displayName,
            username: c.username,
            role: c.role,
            unit: c.unit,
            idNumber: c.idNumber,
            nisn: c.nisn,
            nis: c.nis,
            birthPlace: c.birthPlace,
            birthDate: c.birthDate,
            bio: '',
            active: defaultActive,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          batch.set(doc(db, 'users', newUid, 'private', 'info'), {
            uid: newUid,
            email: authEmail,
            phone: '',
            updatedAt: serverTimestamp(),
          });

          batch.set(doc(db, 'username_auth', c.username), {
            uid: newUid,
            salt: encrypted.salt,
            iv: encrypted.iv,
            encryptedEmail: encrypted.encryptedEmail,
            updatedAt: serverTimestamp(),
          });

          if (c.role === 'admin') {
            batch.set(doc(db, 'admins', newUid), {
              uid: newUid,
              grantedBy: uid,
              createdAt: serverTimestamp(),
            });
          }

          await batch.commit();
          setCachedUsernameEmail(c.username, authEmail);
          importedCount++;
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === 'auth/operation-not-allowed') {
            throw new Error(
              'Metode Email/Password belum diaktifkan di Firebase Console (Authentication → Sign-in method → Email/Password).'
            );
          }
          if (code === 'auth/email-already-in-use') {
            errors.push(
              `Baris ${c.rowNum} (${c.displayName}): Username "@${c.username}" sudah terdaftar di autentikasi.`
            );
          } else if (code === 'auth/weak-password') {
            errors.push(`Baris ${c.rowNum} (${c.displayName}): Password terlalu lemah.`);
          } else {
            errors.push(
              `Baris ${c.rowNum} (${c.displayName}): ${err instanceof Error ? err.message : 'Gagal menyimpan akun.'}`
            );
          }
        }
      }
    } finally {
      await signOut(secondaryAuth).catch(() => {});
    }

    return {
      ok: importedCount > 0,
      importedCount,
      skippedCount: rawItems.length - importedCount,
      errors,
    } as T;
  }

  if (path === '/api/users' && m === 'POST') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menambah pengguna.');
    const email = clampStr(body.email, 120).toLowerCase();
    const displayName = clampStr(body.displayName, 80);
    const username = sanitizeUsername(body.username || (email ? email.split('@')[0] : ''));
    const password = typeof body.password === 'string' ? body.password : '';
    const targetRole = String(body.role || 'guru') as SystemRole;
    const unit = clampStr(body.unit, 60);
    const nisn = clampStr(body.nisn, 30);
    const nis = clampStr(body.nis, 30);
    const birthPlace = clampStr(body.birthPlace, 60);
    const birthDate = clampStr(body.birthDate, 20);
    const idNumber = clampStr(body.idNumber, 40) || nis || nisn;
    const phone = clampStr(body.phone, 30);
    const bio = clampStr(body.bio, 240);
    const active = body.active !== false;

    if (!displayName || !ALLOWED_ROLES.has(targetRole)) {
      throw new Error('Nama lengkap dan peran akses wajib diisi.');
    }

    if (password) {
      if (!username) {
        throw new Error('Username wajib diisi jika akun dibuat dengan password.');
      }
      const envRef = doc(db, 'username_auth', username);
      const existingEnv = await getDoc(envRef);
      if (existingEnv.exists()) {
        throw new Error(`Username "${username}" sudah digunakan.`);
      }

      const authEmail =
        email && email.includes('@') ? email : `${username}@sipalak.smkn1sambeng.local`;
      const authPassword = await toFirebaseAuthPassword(password);

      let newUid = '';
      const secondaryAuth = getSecondaryAuth();
      try {
        const cred = await createUserWithEmailAndPassword(secondaryAuth, authEmail, authPassword);
        newUid = cred.user.uid;
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'auth/operation-not-allowed') {
          throw new Error(
            'Metode Email/Password belum diaktifkan di Firebase Console (Authentication → Sign-in method → Email/Password).'
          );
        }
        if (code === 'auth/email-already-in-use') {
          throw new Error('Email atau username tersebut sudah terdaftar pada autentikasi.');
        }
        if (code === 'auth/weak-password') {
          throw new Error('Password tidak memenuhi kebijakan keamanan server.');
        }
        throw err;
      } finally {
        await signOut(secondaryAuth).catch(() => {});
      }

      try {
        await setDoc(doc(db, 'users', newUid), {
          uid: newUid,
          displayName,
          username,
          role: targetRole,
          unit,
          idNumber,
          nisn,
          nis,
          birthPlace,
          birthDate,
          bio,
          active,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${newUid}`);
      }

      try {
        await setDoc(doc(db, 'users', newUid, 'private', 'info'), {
          uid: newUid,
          email: email || authEmail,
          phone,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `users/${newUid}/private/info`);
      }

      if (targetRole === 'admin') {
        try {
          await setDoc(doc(db, 'admins', newUid), {
            uid: newUid,
            grantedBy: uid,
            createdAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `admins/${newUid}`);
        }
      }

      try {
        await upsertUsernameEnvelope(newUid, username, password, authEmail);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `username_auth/${username}`);
      }

      return { id: newUid, createdDirect: true } as T;
    }

    if (!email || !email.includes('@')) {
      throw new Error('Isi Password atau Email Google yang valid.');
    }

    try {
      const existingInvites = await getDocs(
        query(collection(db, 'user_invites'), where('email', '==', email))
      );
      if (existingInvites.docs.some((d) => d.data().claimed === false)) {
        throw new Error('Email tersebut sudah terdaftar dalam undangan akun aktif.');
      }

      const ref = await addDoc(collection(db, 'user_invites'), {
        email,
        displayName,
        username,
        role: targetRole,
        unit,
        idNumber,
        phone,
        bio,
        active,
        claimed: false,
        claimedByUid: '',
        invitedBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { id: ref.id, createdDirect: false } as T;
    } catch (err) {
      if (err instanceof Error && err.message.includes('sudah terdaftar')) throw err;
      handleFirestoreError(err, OperationType.CREATE, 'user_invites');
    }
  }

  if (path.startsWith('/api/users/') && m === 'PUT') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mengubah pengguna.');
    const targetUid = path.slice('/api/users/'.length);
    const userRef = doc(db, 'users', targetUid);
    const existingSnap = await getDoc(userRef);
    if (!existingSnap.exists()) throw new Error('Pengguna tidak ditemukan.');
    const existing = existingSnap.data();

    const displayName = clampStr(body.displayName, 80) || String(existing.displayName);
    const username =
      body.username !== undefined
        ? sanitizeUsername(body.username)
        : String(existing.username ?? '');
    const targetRole = String(body.role || existing.role) as SystemRole;
    const unit = body.unit !== undefined ? clampStr(body.unit, 60) : String(existing.unit ?? '');
    const nisn = body.nisn !== undefined ? clampStr(body.nisn, 30) : String(existing.nisn ?? '');
    const nis = body.nis !== undefined ? clampStr(body.nis, 30) : String(existing.nis ?? '');
    const birthPlace =
      body.birthPlace !== undefined
        ? clampStr(body.birthPlace, 60)
        : String(existing.birthPlace ?? '');
    const birthDate =
      body.birthDate !== undefined
        ? clampStr(body.birthDate, 20)
        : String(existing.birthDate ?? '');
    const idNumber =
      body.idNumber !== undefined
        ? clampStr(body.idNumber, 40) || nis || nisn
        : String(existing.idNumber ?? '') || nis || nisn;
    const bio = body.bio !== undefined ? clampStr(body.bio, 240) : String(existing.bio ?? '');
    const active = body.active !== undefined ? Boolean(body.active) : existing.active !== false;
    const newPassword = typeof body.password === 'string' ? body.password : '';

    if (!ALLOWED_ROLES.has(targetRole)) throw new Error('Peran tidak valid.');
    if (targetUid === uid && (!active || targetRole !== 'admin')) {
      throw new Error('Anda tidak dapat menonaktifkan atau menurunkan peran akun sendiri.');
    }
    if (newPassword && targetUid !== uid) {
      throw new Error(
        'Password akun lain hanya dapat diatur saat pembuatan akun atau diubah oleh pemiliknya di Profil Saya.'
      );
    }

    try {
      await updateDoc(userRef, {
        displayName,
        username,
        role: targetRole,
        unit,
        idNumber,
        nisn,
        nis,
        birthPlace,
        birthDate,
        bio,
        active,
        updatedAt: serverTimestamp(),
      });

      const adminDocRef = doc(db, 'admins', targetUid);
      if (targetRole === 'admin') {
        const adminSnap = await getDoc(adminDocRef);
        if (!adminSnap.exists()) {
          await setDoc(adminDocRef, {
            uid: targetUid,
            grantedBy: uid,
            createdAt: serverTimestamp(),
          });
        }
      } else if (targetUid !== uid) {
        await deleteDoc(adminDocRef).catch(() => {
          // Ignore if not present
        });
      }

      if (newPassword && targetUid === uid) {
        const authEmail = (user.email || '').trim().toLowerCase();
        if (!authEmail) {
          throw new Error('Email akun tidak ditemukan.');
        }
        const authNewPassword = await toFirebaseAuthPassword(newPassword);
        const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
        if (hasPasswordProvider) {
          await updatePassword(user, authNewPassword);
        } else {
          await linkWithCredential(user, EmailAuthProvider.credential(authEmail, authNewPassword));
        }
        const activeUsername = sanitizeUsername(
          username || String(existing.username ?? '') || authEmail.split('@')[0]
        );
        if (activeUsername) {
          await upsertUsernameEnvelope(uid, activeUsername, newPassword, authEmail);
        }
      }

      return { ok: true } as T;
    } catch (err) {
      const hasFirebaseCode =
        typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'string';
      if (!hasFirebaseCode && err instanceof Error) throw err;
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUid}`);
    }
  }

  if (path.startsWith('/api/users/') && m === 'DELETE') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menghapus pengguna.');
    const targetUid = path.slice('/api/users/'.length);
    if (targetUid === uid) throw new Error('Tidak dapat menghapus akun sendiri.');
    try {
      const targetUserSnap = await getDoc(doc(db, 'users', targetUid));
      const targetUsername = targetUserSnap.exists()
        ? sanitizeUsername(targetUserSnap.data().username)
        : '';
      if (targetUsername) {
        const envSnap = await getDoc(doc(db, 'username_auth', targetUsername));
        if (envSnap.exists() && envSnap.data().uid === targetUid) {
          await deleteDoc(doc(db, 'username_auth', targetUsername)).catch(() => {});
        }
      }
      await deleteDoc(doc(db, 'users', targetUid, 'private', 'info')).catch(() => {});
      await deleteDoc(doc(db, 'admins', targetUid)).catch(() => {});
      await deleteDoc(doc(db, 'users', targetUid));
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${targetUid}`);
    }
  }

  if (path.startsWith('/api/invites/') && m === 'PUT') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat mengubah undangan.');
    const inviteId = path.slice('/api/invites/'.length);
    const invRef = doc(db, 'user_invites', inviteId);
    const snap = await getDoc(invRef);
    if (!snap.exists()) throw new Error('Undangan tidak ditemukan.');
    const existing = snap.data();

    const targetRole = String(body.role || existing.role) as SystemRole;
    if (!ALLOWED_ROLES.has(targetRole)) throw new Error('Peran tidak valid.');

    try {
      await updateDoc(invRef, {
        displayName: clampStr(body.displayName, 80) || String(existing.displayName),
        username:
          body.username !== undefined
            ? sanitizeUsername(body.username)
            : String(existing.username ?? ''),
        role: targetRole,
        unit: body.unit !== undefined ? clampStr(body.unit, 60) : String(existing.unit ?? ''),
        idNumber:
          body.idNumber !== undefined ? clampStr(body.idNumber, 40) : String(existing.idNumber ?? ''),
        phone: body.phone !== undefined ? clampStr(body.phone, 30) : String(existing.phone ?? ''),
        bio: body.bio !== undefined ? clampStr(body.bio, 240) : String(existing.bio ?? ''),
        active: body.active !== undefined ? Boolean(body.active) : existing.active !== false,
        updatedAt: serverTimestamp(),
      });
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `user_invites/${inviteId}`);
    }
  }

  if (path.startsWith('/api/invites/') && m === 'DELETE') {
    if (!isAdmin) throw new Error('Hanya Administrator Lab yang dapat menghapus undangan.');
    const inviteId = path.slice('/api/invites/'.length);
    try {
      await deleteDoc(doc(db, 'user_invites', inviteId));
      return { ok: true } as T;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `user_invites/${inviteId}`);
    }
  }

  throw new Error(`Operasi tidak dikenali: ${m} ${path}`);
}

function sanitizeRestoreDocId(raw: unknown, fallbackPrefix: string, idx: number): string {
  const cleaned =
    typeof raw === 'string'
      ? raw
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 120)
      : '';
  return cleaned || `${fallbackPrefix}_${Date.now()}_${idx + 1}`;
}

export async function restoreDatabaseBackup(
  payload: DatabaseBackupPayload,
  mode: RestoreBackupMode = 'merge',
  onProgress?: (msg: string) => void
): Promise<RestoreBackupResult> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Anda harus login terlebih dahulu untuk melakukan restore database.');
  }
  const adminUid = currentUser.uid;
  const adminSnap = await getDoc(doc(db, 'admins', adminUid));
  if (!adminSnap.exists()) {
    throw new Error('Hanya Administrator Lab yang dapat melakukan restore database.');
  }

  const result: RestoreBackupResult = {
    users: 0,
    assets: 0,
    loans: 0,
    schedules: 0,
    maintenances: 0,
    attendances: 0,
    settingsUpdated: false,
    deleted: 0,
    skipped: 0,
    errors: [],
  };

  const recordError = (msg: string) => {
    result.skipped += 1;
    if (result.errors.length < 15) {
      result.errors.push(msg);
    }
  };

  const { data } = payload;

  // 1. Optional Settings Restore (Branding & Google Sheet)
  try {
    if (payload.branding?.appName && payload.branding?.schoolName) {
      await saveFirestoreBranding({
        appName: payload.branding.appName,
        appSubtitle: payload.branding.appSubtitle || DEFAULT_BRANDING.appSubtitle,
        schoolName: payload.branding.schoolName,
        logoDataUrl: payload.branding.logoDataUrl || '',
      });
      result.settingsUpdated = true;
    }
    if (payload.googleSheetSettings) {
      await saveGoogleSheetSettings({
        sheetUrl:
          payload.googleSheetSettings.sheetUrl || DEFAULT_GOOGLE_SHEET_SETTINGS.sheetUrl,
        webAppUrl: payload.googleSheetSettings.webAppUrl || '',
        autoSync: Boolean(payload.googleSheetSettings.autoSync),
        lastSyncAt: payload.googleSheetSettings.lastSyncAt || '',
      });
      result.settingsUpdated = true;
    }
  } catch (err) {
    result.errors.push(
      `Pengaturan sebagian dilewati: ${err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.'}`
    );
  }

  // 2. If mode === 'replace', clean up non-backup operational docs first (dependency order)
  const restoredUserIds = new Set<string>();
  const restoredAssetIds = new Set<string>();
  const restoredLoanIds = new Set<string>();
  const restoredScheduleIds = new Set<string>();
  const restoredMaintIds = new Set<string>();
  const restoredAttIds = new Set<string>();

  if (mode === 'replace') {
    onProgress?.('Membersihkan data tambahan sebelum memulihkan backup penuh...');
    const incomingAssetIds = new Set(
      data.assets.map((a, i) => sanitizeRestoreDocId(a.id, 'asset', i))
    );
    const incomingLoanIds = new Set(
      data.loans.map((l, i) => sanitizeRestoreDocId(l.id, 'loan', i))
    );
    const incomingScheduleIds = new Set(
      data.schedules.map((s, i) => sanitizeRestoreDocId(s.id, 'sched', i))
    );
    const incomingMaintIds = new Set(
      data.maintenances.map((m, i) => sanitizeRestoreDocId(m.id, 'maint', i))
    );
    const incomingAttIds = new Set(
      data.attendances.map((a, i) => sanitizeRestoreDocId(a.id, 'att', i))
    );

    const [locksSnap, loansSnap, schedulesSnap, maintsSnap, attsSnap, assetsSnap] =
      await Promise.all([
        getDocs(collection(db, 'asset_locks')),
        getDocs(collection(db, 'loans')),
        getDocs(collection(db, 'schedules')),
        getDocs(collection(db, 'maintenances')),
        getDocs(collection(db, 'attendances')),
        getDocs(collection(db, 'assets')),
      ]);

    const delDocSafe = async (colName: string, id: string) => {
      try {
        await deleteDoc(doc(db, colName, id));
        result.deleted += 1;
      } catch {
        // Ignore individual delete failure
      }
    };

    for (const d of locksSnap.docs) {
      await delDocSafe('asset_locks', d.id);
    }
    for (const d of loansSnap.docs) {
      if (!incomingLoanIds.has(d.id)) await delDocSafe('loans', d.id);
    }
    for (const d of schedulesSnap.docs) {
      if (!incomingScheduleIds.has(d.id)) await delDocSafe('schedules', d.id);
    }
    for (const d of maintsSnap.docs) {
      if (!incomingMaintIds.has(d.id)) await delDocSafe('maintenances', d.id);
    }
    for (const d of attsSnap.docs) {
      if (!incomingAttIds.has(d.id)) await delDocSafe('attendances', d.id);
    }
    for (const d of assetsSnap.docs) {
      if (!incomingAssetIds.has(d.id)) await delDocSafe('assets', d.id);
    }
  }

  // 3. Restore Users
  onProgress?.(`Memulihkan data pengguna (${data.users.length})...`);
  for (let i = 0; i < data.users.length; i += 1) {
    const u = data.users[i];
    const targetUid = sanitizeRestoreDocId(u.uid, 'user', i);
    const displayName = clampStr(u.displayName, 80);
    if (!displayName) {
      recordError(`User baris ${i + 1}: nama kosong.`);
      continue;
    }
    const rawRole = String(u.role || 'pengguna') as SystemRole;
    const role: SystemRole = ALLOWED_ROLES.has(rawRole) ? rawRole : 'pengguna';
    const isSelf = targetUid === adminUid;
    const safeRole: SystemRole = isSelf ? 'admin' : role;
    const safeActive = isSelf ? true : u.active !== false;
    const nisn = clampStr(u.nisn, 30);
    const nis = clampStr(u.nis, 30);
    const idNumber = clampStr(u.idNumber, 40) || nis || nisn;

    try {
      const userRef = doc(db, 'users', targetUid);
      const existingSnap = await getDoc(userRef);
      if (existingSnap.exists()) {
        await updateDoc(userRef, {
          displayName,
          username: sanitizeUsername(u.username),
          role: safeRole,
          unit: clampStr(u.unit, 60),
          idNumber,
          nisn,
          nis,
          birthPlace: clampStr(u.birthPlace, 60),
          birthDate: clampStr(u.birthDate, 20),
          bio: clampStr(u.bio, 240),
          active: safeActive,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(userRef, {
          uid: targetUid,
          displayName,
          username: sanitizeUsername(u.username),
          role: safeRole,
          unit: clampStr(u.unit, 60),
          idNumber,
          nisn,
          nis,
          birthPlace: clampStr(u.birthPlace, 60),
          birthDate: clampStr(u.birthDate, 20),
          bio: clampStr(u.bio, 240),
          active: safeActive,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (safeRole === 'admin') {
        const admSnap = await getDoc(doc(db, 'admins', targetUid));
        if (!admSnap.exists()) {
          await setDoc(doc(db, 'admins', targetUid), {
            uid: targetUid,
            grantedBy: adminUid,
            createdAt: serverTimestamp(),
          });
        }
      }
      restoredUserIds.add(targetUid);
      result.users += 1;
    } catch (err) {
      recordError(`User "${displayName}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  // 4. Restore Assets (Inventaris) — build lookup maps for Loans & Maintenances
  onProgress?.(`Memulihkan inventaris aset (${data.assets.length})...`);
  const assetIdLookup = new Map<string, string>();
  const assetCodeLookup = new Map<string, string>();
  const existingAssetsSnap = await getDocs(
    query(collection(db, 'assets'), where('labScope', '==', 'smkn1sambeng'))
  );
  existingAssetsSnap.docs.forEach((d) => {
    assetIdLookup.set(d.id, d.id);
    const code = clampStr(d.data().code, 50).toLowerCase();
    if (code) assetCodeLookup.set(code, d.id);
  });

  for (let i = 0; i < data.assets.length; i += 1) {
    const a = data.assets[i];
    const targetId = sanitizeRestoreDocId(a.id, 'asset', i);
    const code = clampStr(a.code, 50);
    const name = clampStr(a.name, 100);
    if (!code || !name) {
      recordError(`Aset baris ${i + 1}: kode atau nama kosong.`);
      continue;
    }
    const category: AssetCategory = ALLOWED_ASSET_CATEGORIES.has(a.category)
      ? a.category
      : 'Lainnya';
    const condition: AssetCondition = ALLOWED_ASSET_CONDITIONS.has(a.condition)
      ? a.condition
      : 'Baik';
    const brand = clampStr(a.brand, 80) || '-';
    const location = clampStr(a.location, 100) || 'Lab Komputer';
    const fundingSource = clampStr(a.fundingSource, 80);
    const rawYear = Number(a.procurementYear);
    const procurementYear =
      Number.isFinite(rawYear) && rawYear >= 1990 && rawYear <= 2100
        ? rawYear
        : new Date().getFullYear();
    const nextMaintenanceDate = clampStr(a.nextMaintenanceDate, 20);

    try {
      const assetRef = doc(db, 'assets', targetId);
      const existingSnap = await getDoc(assetRef);
      if (existingSnap.exists()) {
        await updateDoc(assetRef, {
          code,
          name,
          category,
          brand,
          condition,
          location,
          fundingSource,
          procurementYear,
          nextMaintenanceDate,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(assetRef, {
          code,
          name,
          category,
          brand,
          condition,
          location,
          fundingSource,
          procurementYear,
          nextMaintenanceDate,
          labScope: 'smkn1sambeng',
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (a.id) assetIdLookup.set(String(a.id), targetId);
      assetIdLookup.set(targetId, targetId);
      assetCodeLookup.set(code.toLowerCase(), targetId);
      restoredAssetIds.add(targetId);
      result.assets += 1;
    } catch (err) {
      recordError(`Aset "${code}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  // 5. Restore Loans (closed/pending first, active Disetujui/Dipinjam last to respect asset_locks)
  onProgress?.(`Memulihkan transaksi peminjaman (${data.loans.length})...`);
  const orderedLoans = [...data.loans].sort((a, b) => {
    const aActive = a.status === 'Disetujui' || a.status === 'Dipinjam' ? 1 : 0;
    const bActive = b.status === 'Disetujui' || b.status === 'Dipinjam' ? 1 : 0;
    return aActive - bActive;
  });

  for (let i = 0; i < orderedLoans.length; i += 1) {
    const l = orderedLoans[i];
    const targetId = sanitizeRestoreDocId(l.id, 'loan', i);
    const resolvedAssetId =
      assetIdLookup.get(String(l.assetId || '')) ||
      assetCodeLookup.get(clampStr(l.assetCode, 50).toLowerCase()) ||
      '';
    if (!resolvedAssetId) {
      recordError(`Peminjaman "${l.assetCode || targetId}": aset tidak ditemukan.`);
      continue;
    }

    const assetCode = clampStr(l.assetCode, 50) || '-';
    const assetName = clampStr(l.assetName, 100) || assetCode;
    const borrowerName = clampStr(l.borrowerName, 80) || 'Peminjam';
    const borrowerRole: PersonRole = ALLOWED_PERSON_ROLES.has(l.borrowerRole)
      ? l.borrowerRole
      : 'Siswa';
    const unit = clampStr(l.unit, 60) || '-';
    const borrowDate = clampStr(l.borrowDate, 20) || todayIsoFallback();
    const returnDate = clampStr(l.returnDate, 20) || borrowDate;
    const lessonPeriod = clampStr(l.lessonPeriod, 40);
    const borrowTime = clampStr(l.borrowTime, 10);
    const returnTime = clampStr(l.returnTime, 10);
    const purpose = clampStr(l.purpose, 240) || 'Peminjaman perangkat';
    const status: LoanStatus = ALLOWED_LOAN_STATUSES.has(l.status) ? l.status : 'Menunggu';
    const notes = clampStr(l.notes, 240);

    try {
      const loanRef = doc(db, 'loans', targetId);
      const lockRef = doc(db, 'asset_locks', resolvedAssetId);
      const [existingSnap, existingLockSnap] = await Promise.all([
        getDoc(loanRef),
        getDoc(lockRef),
      ]);

      if (existingSnap.exists()) {
        const existingData = existingSnap.data();
        const existingAssetId = String(existingData.assetId || resolvedAssetId);
        const targetLockRef = doc(db, 'asset_locks', existingAssetId);
        const batch = writeBatch(db);
        batch.update(loanRef, {
          status,
          notes,
          returnDate,
          updatedAt: serverTimestamp(),
        });
        if (status === 'Disetujui' || status === 'Dipinjam') {
          batch.set(targetLockRef, {
            assetId: existingAssetId,
            loanId: targetId,
            requesterId: String(existingData.requesterId || adminUid),
            status,
            labScope: 'smkn1sambeng',
            updatedAt: serverTimestamp(),
          });
        } else {
          const curLock = await getDoc(targetLockRef);
          if (curLock.exists() && curLock.data().loanId === targetId) {
            batch.delete(targetLockRef);
          }
        }
        await batch.commit();
      } else {
        // Note: rules require !exists(/asset_locks/$(assetId)) when creating a loan.
        // If an older lock sits on the asset while we're restoring an active loan, skip lock conflict safely.
        if (existingLockSnap.exists() && (status === 'Menunggu' || status === 'Dikembalikan' || status === 'Ditolak')) {
          recordError(
            `Peminjaman "${assetCode}" (${borrowerName}): aset sedang terkunci oleh peminjaman aktif lain.`
          );
          continue;
        }
        if (existingLockSnap.exists()) {
          await deleteDoc(lockRef);
        }

        await setDoc(loanRef, {
          assetId: resolvedAssetId,
          assetCode,
          assetName,
          requesterId: adminUid,
          borrowerName,
          borrowerRole,
          unit,
          borrowDate,
          returnDate,
          lessonPeriod,
          borrowTime,
          returnTime,
          purpose,
          status: 'Menunggu',
          notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (status !== 'Menunggu') {
          const batch = writeBatch(db);
          batch.update(loanRef, {
            status,
            notes,
            returnDate,
            updatedAt: serverTimestamp(),
          });
          if (status === 'Disetujui' || status === 'Dipinjam') {
            batch.set(lockRef, {
              assetId: resolvedAssetId,
              loanId: targetId,
              requesterId: adminUid,
              status,
              labScope: 'smkn1sambeng',
              updatedAt: serverTimestamp(),
            });
          }
          await batch.commit();
        }
      }

      restoredLoanIds.add(targetId);
      result.loans += 1;
    } catch (err) {
      recordError(`Peminjaman "${assetCode}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  // 6. Restore Schedules (Aula & Multimedia)
  onProgress?.(`Memulihkan jadwal Aula & Multimedia (${data.schedules.length})...`);
  for (let i = 0; i < data.schedules.length; i += 1) {
    const s = data.schedules[i];
    const targetId = sanitizeRestoreDocId(s.id, 'sched', i);
    const activity = clampStr(s.activity, 120);
    if (!activity) {
      recordError(`Jadwal baris ${i + 1}: nama kegiatan kosong.`);
      continue;
    }
    const venue: ScheduleVenue = ALLOWED_SCHEDULE_VENUES.has(s.venue) ? s.venue : 'Aula';
    const date = clampStr(s.date, 20) || todayIsoFallback();
    const endDate = clampStr(s.endDate, 20) || date;
    const startTime = clampStr(s.startTime, 10) || '07:00';
    const endTime = clampStr(s.endTime, 10) || '09:00';
    const lessonPeriod = clampStr(s.lessonPeriod, 40);
    const setupType = clampStr(s.setupType, 60) || 'Reguler / KBM';
    const rawCount = Number(s.participantCount);
    const participantCount =
      Number.isFinite(rawCount) && rawCount >= 0 && rawCount <= 10000 ? rawCount : 0;
    const equipmentNeeds = clampStr(s.equipmentNeeds, 240);
    const notes = clampStr(s.notes, 300);
    const adminNotes = clampStr(s.adminNotes, 300);
    const requesterName = clampStr(s.requesterName, 80) || 'Pemohon';
    const requesterRole: PersonRole = ALLOWED_PERSON_ROLES.has(s.requesterRole)
      ? s.requesterRole
      : 'Guru';
    const unit = clampStr(s.unit, 60) || '-';
    const status: ScheduleStatus = ALLOWED_SCHEDULE_STATUSES.has(s.status)
      ? s.status
      : 'Menunggu';

    try {
      const schedRef = doc(db, 'schedules', targetId);
      const existingSnap = await getDoc(schedRef);
      if (existingSnap.exists()) {
        await updateDoc(schedRef, {
          venue,
          status,
          date,
          endDate,
          startTime,
          endTime,
          lessonPeriod,
          activity,
          setupType,
          participantCount,
          equipmentNeeds,
          notes,
          adminNotes,
          unit,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(schedRef, {
          venue,
          date,
          endDate,
          startTime,
          endTime,
          lessonPeriod,
          activity,
          setupType,
          participantCount,
          equipmentNeeds,
          notes,
          adminNotes: '',
          requesterId: adminUid,
          requesterName,
          requesterRole,
          unit,
          status: 'Menunggu',
          labScope: 'smkn1sambeng',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (status !== 'Menunggu' || adminNotes) {
          await updateDoc(schedRef, {
            status,
            adminNotes,
            updatedAt: serverTimestamp(),
          });
        }
      }
      restoredScheduleIds.add(targetId);
      result.schedules += 1;
    } catch (err) {
      recordError(`Jadwal "${activity}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  // 7. Restore Maintenances
  onProgress?.(`Memulihkan catatan pemeliharaan (${data.maintenances.length})...`);
  for (let i = 0; i < data.maintenances.length; i += 1) {
    const m = data.maintenances[i];
    const targetId = sanitizeRestoreDocId(m.id, 'maint', i);
    const resolvedAssetId =
      assetIdLookup.get(String(m.assetId || '')) ||
      assetCodeLookup.get(clampStr(m.assetCode, 50).toLowerCase()) ||
      '';
    if (!resolvedAssetId) {
      recordError(`Pemeliharaan "${m.assetCode || targetId}": aset tidak ditemukan.`);
      continue;
    }
    const assetCode = clampStr(m.assetCode, 50) || '-';
    const assetName = clampStr(m.assetName, 100) || assetCode;
    const issue = clampStr(m.issue, 240) || 'Perawatan perangkat';
    const actionTaken = clampStr(m.actionTaken, 240);
    const technicianName = clampStr(m.technicianName, 80) || 'Teknisi Lab';
    const maintenanceDate = clampStr(m.maintenanceDate, 20) || todayIsoFallback();
    const status: MaintenanceStatus = ALLOWED_MAINTENANCE_STATUSES.has(m.status)
      ? m.status
      : 'Dijadwalkan';
    const resultingCondition: AssetCondition = ALLOWED_ASSET_CONDITIONS.has(m.resultingCondition)
      ? m.resultingCondition
      : 'Baik';

    try {
      const maintRef = doc(db, 'maintenances', targetId);
      const existingSnap = await getDoc(maintRef);
      if (existingSnap.exists()) {
        await updateDoc(maintRef, {
          issue,
          actionTaken,
          technicianName,
          maintenanceDate,
          status,
          resultingCondition,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(maintRef, {
          assetId: resolvedAssetId,
          assetCode,
          assetName,
          issue,
          actionTaken,
          technicianName,
          maintenanceDate,
          status,
          resultingCondition,
          createdBy: adminUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      restoredMaintIds.add(targetId);
      result.maintenances += 1;
    } catch (err) {
      recordError(`Pemeliharaan "${assetCode}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  // 8. Restore Attendances (Absensi)
  onProgress?.(`Memulihkan data absensi (${data.attendances.length})...`);
  for (let i = 0; i < data.attendances.length; i += 1) {
    const a = data.attendances[i];
    const targetId = sanitizeRestoreDocId(a.id, 'att', i);
    const visitorName = clampStr(a.visitorName, 80);
    if (!visitorName) {
      recordError(`Absensi baris ${i + 1}: nama pengunjung kosong.`);
      continue;
    }
    const date = clampStr(a.date, 20) || todayIsoFallback();
    const checkInTime = clampStr(a.checkInTime, 10) || '07:00';
    const checkOutTime = clampStr(a.checkOutTime, 10);
    const visitorRole: PersonRole = ALLOWED_PERSON_ROLES.has(a.visitorRole)
      ? a.visitorRole
      : 'Siswa';
    const unit = clampStr(a.unit, 60) || '-';
    const activity = clampStr(a.activity, 120) || 'Kunjungan Lab';
    const workstation = clampStr(a.workstation, 40);
    const notes = clampStr(a.notes, 200);

    try {
      const attRef = doc(db, 'attendances', targetId);
      const existingSnap = await getDoc(attRef);
      if (existingSnap.exists()) {
        await updateDoc(attRef, {
          checkOutTime,
          workstation,
          notes,
          activity,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(attRef, {
          userId: adminUid,
          date,
          checkInTime,
          checkOutTime,
          visitorName,
          visitorRole,
          unit,
          activity,
          workstation,
          notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      restoredAttIds.add(targetId);
      result.attendances += 1;
    } catch (err) {
      recordError(`Absensi "${visitorName}": ${err instanceof Error ? err.message : 'gagal'}`);
    }
  }

  return result;
}

function todayIsoFallback(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
