import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Pencil,
  Trash2,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { apiFetch } from '../lib/api';
import { SYSTEM_ROLES, type SystemRole, type UserInvite, type UserProfile } from '../types';

interface UsersTabProps {
  users: UserProfile[];
  invites?: UserInvite[];
  currentUserId: string;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

interface ParsedImportUser {
  rowNum: number;
  displayName: string;
  nisn: string;
  nis: string;
  birthPlace: string;
  birthDate: string;
  username: string;
  password: string;
  unit?: string;
  role?: string;
  error: string | null;
}

const EXCEL_TEMPLATE_ROWS: string[][] = [
  ['nama', 'kelas', 'nisn', 'nis', 'tempat_lahir', 'tanggal_lahir', 'username', 'password'],
  ['Ahmad Fauzi', 'X AKL 1', '0081234567', '2024001', 'Lamongan', '2008-05-14', 'ahmad.fauzi', 'siswa123'],
  ['Siti Aisyah', 'XI TKJ 2', '0087654321', '2024002', 'Lamongan', '2008-09-21', 'siti.aisyah', 'siswa123'],
];

const DEFAULT_IMPORT_SAMPLE = EXCEL_TEMPLATE_ROWS.map((row) => row.join('\t')).join('\n');

function sanitizeUsernameClient(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40);
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cols: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cols.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 3).join('\n');
  const tabCount = (sample.match(/\t/g) || []).length;
  const semiCount = (sample.match(/;/g) || []).length;
  const commaCount = (sample.match(/,/g) || []).length;
  if (tabCount >= semiCount && tabCount >= commaCount && tabCount > 0) return '\t';
  if (semiCount > commaCount) return ';';
  return ',';
}

function parseImportUsers(text: string, existingUsernames: Set<string>): ParsedImportUser[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const delimiter = detectDelimiter(lines);
  const headerKeywords = new Set([
    'nama',
    'namalengkap',
    'namasiswa',
    'name',
    'displayname',
    'kelas',
    'kelasberapa',
    'unit',
    'nisn',
    'nis',
    'username',
    'namapengguna',
    'password',
    'katasandi',
  ]);

  let headerLineIdx = -1;
  let headerCols: string[] = [];
  for (let h = 0; h < Math.min(5, lines.length); h++) {
    const normalized = splitDelimitedLine(lines[h], delimiter).map((c) =>
      c.toLowerCase().replace(/[^a-z0-9]/g, '')
    );
    const matchCount = normalized.filter((c) => headerKeywords.has(c)).length;
    if (normalized.length >= 2 && matchCount >= 2) {
      headerLineIdx = h;
      headerCols = normalized;
      break;
    }
  }
  const looksLikeHeader = headerLineIdx !== -1;

  const colIndex = {
    displayName: 0,
    unit: 1,
    nisn: 2,
    nis: 3,
    birthPlace: 4,
    birthDate: 5,
    username: 6,
    password: 7,
    role: -1,
  };

  if (looksLikeHeader) {
    const findIdx = (candidates: string[], exclude: string[] = []) => {
      const isExcluded = (c: string) => exclude.some((ex) => c === ex || c.includes(ex));
      const exactIdx = headerCols.findIndex(
        (c) => !isExcluded(c) && candidates.some((cand) => c === cand)
      );
      if (exactIdx !== -1) return exactIdx;
      return headerCols.findIndex(
        (c) => !isExcluded(c) && candidates.some((cand) => c.includes(cand))
      );
    };
    const idxName = findIdx(
      ['namalengkap', 'displayname', 'namasiswa', 'nama', 'name'],
      ['namapengguna', 'username']
    );
    const idxNisn = findIdx(['nisn']);
    const idxNis = headerCols.findIndex((c) => c === 'nis' || c === 'nip');
    const idxBirthPlace = findIdx(['tempatlahir', 'tmplahir', 'birthplace', 'tempat']);
    const idxBirthDate = findIdx(['tanggallahir', 'tgllahir', 'birthdate', 'tanggal', 'tgl']);
    const idxUsername = findIdx(['username', 'namapengguna', 'user']);
    const idxPassword = findIdx(['password', 'katasandi', 'sandi', 'pass']);
    const idxUnit = findIdx(['kelasberapa', 'kelas', 'rombel', 'jurusan', 'unit']);
    const idxRole = findIdx(['peran', 'role']);

    if (idxName !== -1) colIndex.displayName = idxName;
    if (idxNisn !== -1) colIndex.nisn = idxNisn;
    if (idxNis !== -1) colIndex.nis = idxNis;
    if (idxBirthPlace !== -1) colIndex.birthPlace = idxBirthPlace;
    if (idxBirthDate !== -1) colIndex.birthDate = idxBirthDate;
    if (idxUsername !== -1) colIndex.username = idxUsername;
    if (idxPassword !== -1) colIndex.password = idxPassword;
    colIndex.unit = idxUnit;
    colIndex.role = idxRole;
  }

  const dataLines = looksLikeHeader ? lines.slice(headerLineIdx + 1) : lines;
  const seenBatchUsernames = new Set<string>();

  return dataLines.map((line, i) => {
    const cols = splitDelimitedLine(line, delimiter);
    const getCol = (idx: number) => (idx >= 0 && idx < cols.length ? cols[idx].trim() : '');

    // Support both 8-col (with kelas) and 7-col (without kelas) headerless pasted rows
    const useLegacy7ColOrder = !looksLikeHeader && cols.length <= 7;
    const displayName = getCol(useLegacy7ColOrder ? 0 : colIndex.displayName).slice(0, 80);
    const unit = useLegacy7ColOrder
      ? ''
      : colIndex.unit >= 0
        ? getCol(colIndex.unit).slice(0, 60)
        : '';
    const nisn = getCol(useLegacy7ColOrder ? 1 : colIndex.nisn).slice(0, 30);
    const nis = getCol(useLegacy7ColOrder ? 2 : colIndex.nis).slice(0, 30);
    const birthPlace = getCol(useLegacy7ColOrder ? 3 : colIndex.birthPlace).slice(0, 60);
    const birthDate = getCol(useLegacy7ColOrder ? 4 : colIndex.birthDate).slice(0, 20);
    const username = sanitizeUsernameClient(
      getCol(useLegacy7ColOrder ? 5 : colIndex.username)
    );
    const password = getCol(useLegacy7ColOrder ? 6 : colIndex.password);
    const role = colIndex.role >= 0 ? getCol(colIndex.role).toLowerCase() : '';

    let error: string | null = null;
    if (!displayName) {
      error = 'Nama wajib diisi';
    } else if (!username) {
      error = 'Username tidak valid/kosong';
    } else if (!password) {
      error = 'Password wajib diisi';
    } else if (seenBatchUsernames.has(username)) {
      error = 'Username duplikat di file';
    } else if (existingUsernames.has(username)) {
      error = 'Username sudah terdaftar';
    }
    if (username) {
      seenBatchUsernames.add(username);
    }

    return {
      rowNum: i + 1,
      displayName,
      nisn,
      nis,
      birthPlace,
      birthDate,
      username,
      password,
      unit,
      role,
      error,
    };
  });
}

function cleanTsvCell(val: string): string {
  return val.replace(/[\t\r\n]+/g, ' ').trim();
}

function serializeImportRowsToTsv(rows: ParsedImportUser[]): string {
  const hasRole = rows.some((r) => Boolean(r.role));
  const header = hasRole
    ? [...EXCEL_TEMPLATE_ROWS[0], 'peran']
    : [...EXCEL_TEMPLATE_ROWS[0]];
  const lines = [header.join('\t')];
  for (const r of rows) {
    const cols = [
      cleanTsvCell(r.displayName),
      cleanTsvCell(r.unit || ''),
      cleanTsvCell(r.nisn),
      cleanTsvCell(r.nis),
      cleanTsvCell(r.birthPlace),
      cleanTsvCell(r.birthDate),
      cleanTsvCell(r.username),
      cleanTsvCell(r.password),
    ];
    if (hasRole) {
      cols.push(cleanTsvCell(r.role || ''));
    }
    lines.push(cols.join('\t'));
  }
  return lines.join('\n');
}

export const UsersTab: React.FC<UsersTabProps> = ({
  users,
  invites = [],
  currentUserId,
  onRefresh,
  onNotify,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingKind, setEditingKind] = useState<'user' | 'invite' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<SystemRole>('guru');
  const [unit, setUnit] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [nisn, setNisn] = useState('');
  const [nis, setNis] = useState('');
  const [birthPlace, setBirthPlace] = useState('');
  const [birthDate, setBirthDate] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  // Bulk Import State
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState(DEFAULT_IMPORT_SAMPLE);
  const [importRole, setImportRole] = useState<SystemRole>('siswa');
  const [importUnit, setImportUnit] = useState('');
  const [importActive, setImportActive] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [showOnlyImportErrors, setShowOnlyImportErrors] = useState(false);
  const [editingImportRow, setEditingImportRow] = useState<ParsedImportUser | null>(null);
  const [importResult, setImportResult] = useState<{
    importedCount: number;
    skippedCount: number;
    errors: string[];
  } | null>(null);

  const existingUsernames = useMemo(() => {
    const set = new Set<string>();
    for (const u of users) {
      if (u.username) set.add(u.username.trim().toLowerCase());
    }
    return set;
  }, [users]);

  const parsedImportRows = useMemo(
    () => parseImportUsers(importText, existingUsernames),
    [importText, existingUsernames]
  );

  const validImportRows = useMemo(
    () => parsedImportRows.filter((row) => !row.error),
    [parsedImportRows]
  );

  const invalidImportRows = useMemo(
    () => parsedImportRows.filter((row) => Boolean(row.error)),
    [parsedImportRows]
  );

  const displayedImportRows = useMemo(() => {
    if (showOnlyImportErrors && invalidImportRows.length > 0) {
      return invalidImportRows;
    }
    return parsedImportRows.slice(0, 200);
  }, [showOnlyImportErrors, invalidImportRows, parsedImportRows]);

  const openCreate = () => {
    setEditingKind(null);
    setEditingId(null);
    setDisplayName('');
    setUsername('');
    setPassword('');
    setShowPassword(false);
    setRole('guru');
    setUnit('');
    setIdNumber('');
    setNisn('');
    setNis('');
    setBirthPlace('');
    setBirthDate('');
    setEmail('');
    setPhone('');
    setBio('');
    setActive(true);
    setModalOpen(true);
  };

  const openImportFromAddMenu = () => {
    setModalOpen(false);
    setImportResult(null);
    setImportProgress(null);
    setShowOnlyImportErrors(false);
    setEditingImportRow(null);
    if (
      importText === DEFAULT_IMPORT_SAMPLE &&
      (existingUsernames.has('ahmad.fauzi') || existingUsernames.has('siti.aisyah'))
    ) {
      setImportText('');
    }
    setImportOpen(true);
  };

  const openEditUser = (u: UserProfile) => {
    setEditingKind('user');
    setEditingId(u.uid);
    setDisplayName(u.displayName);
    setUsername(u.username);
    setPassword('');
    setShowPassword(false);
    setRole(u.role);
    setUnit(u.unit);
    setIdNumber(u.idNumber);
    setNisn(u.nisn ?? '');
    setNis(u.nis ?? '');
    setBirthPlace(u.birthPlace ?? '');
    setBirthDate(u.birthDate ?? '');
    setEmail('');
    setPhone('');
    setBio(u.bio);
    setActive(u.active);
    setModalOpen(true);
  };

  const openEditInvite = (inv: UserInvite) => {
    setEditingKind('invite');
    setEditingId(inv.id);
    setDisplayName(inv.displayName);
    setUsername(inv.username);
    setPassword('');
    setShowPassword(false);
    setRole(inv.role);
    setUnit(inv.unit);
    setIdNumber(inv.idNumber);
    setNisn('');
    setNis('');
    setBirthPlace('');
    setBirthDate('');
    setEmail(inv.email);
    setPhone(inv.phone);
    setBio(inv.bio);
    setActive(inv.active);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingKind === 'user' && editingId) {
        await apiFetch(`/api/users/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify({
            displayName,
            username,
            role,
            unit,
            idNumber: idNumber || nis || nisn,
            nisn,
            nis,
            birthPlace,
            birthDate,
            bio,
            active,
            ...(editingId === currentUserId && password ? { password } : {}),
          }),
        });
        onNotify('Akun pengguna berhasil diperbarui.');
      } else if (editingKind === 'invite' && editingId) {
        await apiFetch(`/api/invites/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify({
            displayName,
            username,
            role,
            unit,
            idNumber,
            phone,
            bio,
            active,
          }),
        });
        onNotify('Undangan akun berhasil diperbarui.');
      } else {
        const res = await apiFetch<{ id: string; createdDirect?: boolean }>('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            displayName,
            username,
            password,
            role,
            unit,
            idNumber: idNumber || nis || nisn,
            nisn,
            nis,
            birthPlace,
            birthDate,
            email,
            phone,
            bio,
            active,
          }),
        });
        onNotify(
          res.createdDirect
            ? `Akun ${displayName} berhasil dibuat dan langsung dapat masuk menggunakan username & password.`
            : 'Undangan akun berhasil ditambahkan. Pengguna dapat masuk dengan akun Google tersebut.'
        );
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyimpan pengguna.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleImportFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const lowerName = file.name.toLowerCase();

    try {
      if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
        const firstSheetName = workbook.SheetNames[0];
        if (!firstSheetName) {
          onNotify('File Excel tidak memiliki lembar kerja (sheet).', 'error');
          return;
        }
        const sheet = workbook.Sheets[firstSheetName];
        const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          raw: false,
          defval: '',
        });
        const tsvLines = rows
          .map((row) =>
            row
              .map((cell) =>
                String(cell ?? '')
                  .replace(/[\r\n\t]+/g, ' ')
                  .trim()
              )
          )
          .filter((row) => row.some((cell) => cell.length > 0))
          .map((row) => row.join('\t'));

        if (tsvLines.length === 0) {
          onNotify('Data pada file Excel masih kosong.', 'error');
          return;
        }
        setImportText(tsvLines.join('\n'));
        setImportResult(null);
        setEditingImportRow(null);
        setShowOnlyImportErrors(false);
      } else {
        const text = await file.text();
        setImportText(text);
        setImportResult(null);
        setEditingImportRow(null);
        setShowOnlyImportErrors(false);
      }
    } catch {
      onNotify('Gagal membaca file. Pastikan format Excel (.xlsx/.xls) atau CSV valid.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleDownloadTemplate = () => {
    const worksheet = XLSX.utils.aoa_to_sheet(EXCEL_TEMPLATE_ROWS);
    worksheet['!cols'] = [
      { wch: 24 },
      { wch: 14 },
      { wch: 15 },
      { wch: 13 },
      { wch: 18 },
      { wch: 15 },
      { wch: 18 },
      { wch: 15 },
    ];

    // Enforce text formatting on sample data rows so leading zeros (e.g. NISN) and dates stay exact in Excel
    for (let r = 1; r < EXCEL_TEMPLATE_ROWS.length; r++) {
      for (let c = 0; c < EXCEL_TEMPLATE_ROWS[r].length; c++) {
        const cellAddress = XLSX.utils.encode_cell({ r, c });
        const cell = worksheet[cellAddress];
        if (cell) {
          cell.t = 's';
          cell.z = '@';
        }
      }
    }

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Import User');
    XLSX.writeFile(workbook, 'template_import_user.xlsx');
  };

  const startEditImportRow = (row: ParsedImportUser) => {
    setEditingImportRow({ ...row });
  };

  const saveEditImportRow = () => {
    if (!editingImportRow) return;
    const updatedRows = parsedImportRows.map((row) =>
      row.rowNum === editingImportRow.rowNum ? editingImportRow : row
    );
    setImportText(serializeImportRowsToTsv(updatedRows));
    setEditingImportRow(null);
    setImportResult(null);
  };

  const handleBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validImportRows.length === 0) {
      if (invalidImportRows.length > 0) {
        setShowOnlyImportErrors(true);
        setEditingImportRow({ ...invalidImportRows[0] });
        const namesPreview = invalidImportRows
          .slice(0, 4)
          .map((r) => r.displayName || `Baris ${r.rowNum}`)
          .join(', ');
        const suffix =
          invalidImportRows.length > 4 ? ` (+${invalidImportRows.length - 4} lainnya)` : '';
        onNotify(
          `Perbaiki data yang bermasalah terlebih dahulu: ${namesPreview}${suffix}.`,
          'error'
        );
      } else {
        onNotify('Belum ada baris data user yang siap diimpor.', 'error');
      }
      return;
    }

    setImporting(true);
    setImportProgress(null);
    setImportResult(null);

    const BATCH_SIZE = 50;
    const totalBatches = Math.ceil(validImportRows.length / BATCH_SIZE);
    let totalImported = 0;
    let totalSkipped = 0;
    const aggregatedErrors: string[] = [];
    const failedValidRowNums = new Set<number>();

    try {
      for (let b = 0; b < totalBatches; b++) {
        const start = b * BATCH_SIZE;
        const batchRows = validImportRows.slice(start, start + BATCH_SIZE);
        setImportProgress(
          totalBatches > 1
            ? `Mengimpor batch ${b + 1}/${totalBatches} (${start + batchRows.length}/${validImportRows.length})...`
            : `Mengimpor ${validImportRows.length} user...`
        );

        const res = await apiFetch<{
          ok: boolean;
          importedCount: number;
          skippedCount: number;
          errors: string[];
        }>('/api/users/import', {
          method: 'POST',
          body: JSON.stringify({
            defaultRole: importRole,
            defaultUnit: importUnit,
            active: importActive,
            items: batchRows.map((row) => ({
              displayName: row.displayName,
              nisn: row.nisn,
              nis: row.nis,
              birthPlace: row.birthPlace,
              birthDate: row.birthDate,
              username: row.username,
              password: row.password,
              unit: row.unit,
              role: row.role,
            })),
          }),
        });

        totalImported += res.importedCount || 0;
        totalSkipped += res.skippedCount || 0;
        for (const msg of res.errors || []) {
          const match = /^Baris\s+(\d+)\b/.exec(msg);
          if (match) {
            const localIdx = Number(match[1]) - 1;
            const origRow = batchRows[localIdx];
            if (origRow) {
              failedValidRowNums.add(origRow.rowNum);
              aggregatedErrors.push(msg.replace(/^Baris\s+\d+/, `Baris ${origRow.rowNum}`));
              continue;
            }
          }
          aggregatedErrors.push(msg);
        }
      }

      setImportResult({
        importedCount: totalImported,
        skippedCount: totalSkipped,
        errors: aggregatedErrors,
      });

      if (totalImported > 0) {
        await onRefresh();
        const failedServerRows = validImportRows.filter((r) => failedValidRowNums.has(r.rowNum));
        const remainingRows = [...invalidImportRows, ...failedServerRows].sort(
          (a, b) => a.rowNum - b.rowNum
        );

        if (remainingRows.length === 0 && aggregatedErrors.length === 0) {
          onNotify(`${totalImported} user berhasil diimpor dan tersimpan permanen.`);
          setImportText('');
          setImportOpen(false);
        } else {
          if (remainingRows.length > 0) {
            setImportText(serializeImportRowsToTsv(remainingRows));
            setEditingImportRow(null);
          }
          const remainingNames = remainingRows
            .slice(0, 4)
            .map((r) => r.displayName || `Baris ${r.rowNum}`)
            .join(', ');
          const extraCount =
            remainingRows.length > 4 ? ` (+${remainingRows.length - 4} lainnya)` : '';
          onNotify(
            remainingRows.length > 0
              ? `${totalImported} user berhasil diimpor. Perlu diperbaiki: ${remainingNames}${extraCount}.`
              : `${totalImported} user berhasil diimpor, ${aggregatedErrors.length} baris dilewati.`
          );
        }
      } else {
        onNotify(
          aggregatedErrors[0] || 'Semua baris impor gagal atau sudah terdaftar.',
          'error'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal mengimpor user.', 'error');
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  };

  const handleDeleteUser = async (u: UserProfile) => {
    try {
      await apiFetch(`/api/users/${u.uid}`, { method: 'DELETE' });
      onNotify(`Akun ${u.displayName} dihapus.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menghapus pengguna.', 'error');
    }
  };

  const handleDeleteInvite = async (inv: UserInvite) => {
    try {
      await apiFetch(`/api/invites/${inv.id}`, { method: 'DELETE' });
      onNotify(`Undangan untuk ${inv.email} dihapus.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menghapus undangan.', 'error');
    }
  };

  const isEditingOwnUser = editingKind === 'user' && editingId === currentUserId;
  const isEditingOtherUser = editingKind === 'user' && editingId !== currentUserId;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Manajemen Pengguna</h2>
          <p className="text-sm text-slate-500">
            Kelola akun akses guru, siswa, teknisi, dan administrator SI-ASET DIGITAL.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
        >
          <UserPlus className="w-4 h-4" />
          Tambah Pengguna
        </button>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Nama & Identitas</th>
                <th className="px-4 py-3 font-semibold">Peran</th>
                <th className="px-4 py-3 font-semibold">Unit / Kelas</th>
                <th className="px-4 py-3 font-semibold">NISN / NIS / NIP</th>
                <th className="px-4 py-3 font-semibold">Password</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => {
                const ttlText = [u.birthPlace, u.birthDate].filter(Boolean).join(', ');
                return (
                  <tr key={u.uid} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{u.displayName}</div>
                      <div className="font-mono text-xs text-slate-500">
                        {u.username ? `@${u.username}` : u.uid.slice(0, 12)}
                      </div>
                      {ttlText && (
                        <div className="text-[11px] text-slate-400 mt-0.5">TTL: {ttlText}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 capitalize font-medium text-slate-700">{u.role}</td>
                    <td className="px-4 py-3 text-slate-600">{u.unit || '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {u.nisn || u.nis ? (
                        <div className="space-y-0.5">
                          {u.nisn && <div>NISN: {u.nisn}</div>}
                          {u.nis && <div>NIS: {u.nis}</div>}
                        </div>
                      ) : (
                        u.idNumber || '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {u.username ? (
                        <span className="font-mono tracking-wider text-slate-700">••••••</span>
                      ) : (
                        <span className="text-slate-400">Login Google</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-md text-xs font-medium border ${
                          u.active
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {u.active ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditUser(u)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        {u.uid !== currentUserId && (
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {invites.map((inv) => (
                <tr key={`invite-${inv.id}`} className="hover:bg-slate-50/70 bg-amber-50/25">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{inv.displayName}</div>
                    <div className="font-mono text-xs text-slate-500">{inv.email}</div>
                  </td>
                  <td className="px-4 py-3 capitalize font-medium text-slate-700">{inv.role}</td>
                  <td className="px-4 py-3 text-slate-600">{inv.unit || '—'}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">
                    {inv.idNumber || '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-400">Belum diatur</td>
                  <td className="px-4 py-3">
                    <span className="inline-block px-2.5 py-0.5 rounded-md text-xs font-medium border bg-amber-50 text-amber-700 border-amber-200">
                      Menunggu Login Google
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditInvite(inv)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteInvite(inv)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Single User Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-b border-slate-100">
              <h3 className="font-bold text-slate-900">
                {editingKind === 'user'
                  ? 'Edit Akun Pengguna'
                  : editingKind === 'invite'
                    ? 'Edit Undangan Akun'
                    : 'Tambah Akun Pengguna'}
              </h3>
              <div className="flex items-center gap-2">
                {!editingKind && (
                  <button
                    type="button"
                    onClick={openImportFromAddMenu}
                    className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Import User
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <form onSubmit={handleSubmit} className="p-5 space-y-3.5 max-h-[82vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Lengkap *
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Username {!editingKind && password ? '*' : '(Opsional)'}
                  </label>
                  <input
                    type="text"
                    required={!editingKind && Boolean(password)}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="cth. budi.guru"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Peran Akses *
                  </label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as SystemRole)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                  >
                    {SYSTEM_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
                {!editingKind && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Email Google {!password ? '*' : '(Opsional)'}
                    </label>
                    <input
                      type="email"
                      required={!password}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="nama@guru.sma.belajar.id"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                )}
                {editingKind === 'invite' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Email Google
                    </label>
                    <input
                      type="email"
                      disabled
                      value={email}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-500"
                    />
                  </div>
                )}

                {(!editingKind || isEditingOwnUser) && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {isEditingOwnUser
                        ? 'Password Baru (Opsional)'
                        : 'Password (Opsional)'}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={
                          isEditingOwnUser
                            ? 'Kosongkan jika tidak ingin mengubah password'
                            : 'Isi agar akun bisa langsung login dengan Username + Password'
                        }
                        className="w-full pl-3 pr-10 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                        aria-label={showPassword ? 'Sembunyikan password' : 'Lihat password'}
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {!editingKind && (
                      <p className="text-[11px] text-slate-400 mt-1">
                        Jika password diisi, akun langsung aktif tanpa perlu login Google. Jika
                        dikosongkan, pengguna akan masuk memakai Email Google.
                      </p>
                    )}
                  </div>
                )}

                {isEditingOtherUser && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Password
                    </label>
                    <input
                      type="password"
                      disabled
                      value="••••••••"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-400"
                    />
                    <p className="text-[11px] text-slate-400 mt-1">
                      Demi keamanan, password akun lain hanya dapat diatur saat pembuatan akun atau
                      diubah oleh pemiliknya di menu Profil Saya.
                    </p>
                  </div>
                )}

                {editingKind !== 'invite' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">NISN</label>
                      <input
                        type="text"
                        value={nisn}
                        onChange={(e) => setNisn(e.target.value)}
                        placeholder="0081234567"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">NIS</label>
                      <input
                        type="text"
                        value={nis}
                        onChange={(e) => setNis(e.target.value)}
                        placeholder="2024001"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Tempat Lahir
                      </label>
                      <input
                        type="text"
                        value={birthPlace}
                        onChange={(e) => setBirthPlace(e.target.value)}
                        placeholder="Lamongan"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Tanggal Lahir
                      </label>
                      <input
                        type="date"
                        value={birthDate}
                        onChange={(e) => setBirthDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Unit / Kelas
                  </label>
                  <input
                    type="text"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    placeholder="cth. X AKL 1 / Guru Produktif"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">NIP / No. ID</label>
                  <input
                    type="text"
                    value={idNumber}
                    onChange={(e) => setIdNumber(e.target.value)}
                    placeholder="Opsional jika sudah isi NIS"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono"
                  />
                </div>
                {editingKind !== 'user' && (
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      No. Telepon
                    </label>
                    <input
                      type="text"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Bio / Catatan</label>
                <input
                  type="text"
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Akun aktif (dapat masuk ke sistem)
              </label>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Akun'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Import User Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900">Import Data User Massal</h3>
                  <p className="text-xs text-slate-500">
                    Format kolom: Nama, Kelas, NISN, NIS, Tempat Lahir, Tanggal Lahir, Username,
                    Password
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setImportOpen(false);
                    openCreate();
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Tambah 1 User
                </button>
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <form onSubmit={handleBulkImport} className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Peran Default Akun
                  </label>
                  <select
                    value={importRole}
                    onChange={(e) => setImportRole(e.target.value as SystemRole)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                  >
                    {SYSTEM_ROLES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Unit / Kelas Default (Opsional)
                  </label>
                  <input
                    type="text"
                    value={importUnit}
                    onChange={(e) => setImportUnit(e.target.value)}
                    placeholder="cth. X AKL 1 / SMKN 1 Sambeng"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={importActive}
                      onChange={(e) => setImportActive(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Langsung aktifkan akun
                  </label>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label className="block text-xs font-medium text-slate-700">
                  Unggah File Excel (.xlsx / .xls) atau Tempel Data dari Excel
                </label>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh Template Excel (.xlsx)
                </button>
              </div>

              <div>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,text/plain"
                  onChange={handleImportFileUpload}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 mb-2.5"
                />
                <textarea
                  rows={5}
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setImportResult(null);
                    setEditingImportRow(null);
                  }}
                  placeholder="nama	kelas	nisn	nis	tempat_lahir	tanggal_lahir	username	password"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-mono"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Mendukung unggah file Excel (.xlsx / .xls), file CSV, maupun salin-tempel langsung
                  dari baris Excel/Spreadsheet. Otomatis diproses bertahap (50 user per batch) jika
                  jumlah data besar.
                </p>
              </div>

              {invalidImportRows.length > 0 && (
                <div className="rounded-xl border border-rose-200 bg-rose-50/80 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800">
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                      <span>
                        Nama yang Perlu Diperbaiki ({invalidImportRows.length} baris)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowOnlyImportErrors((v) => !v)}
                      className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 text-[11px] font-semibold text-rose-700 hover:bg-rose-100/70 cursor-pointer"
                    >
                      {showOnlyImportErrors
                        ? 'Tampilkan Semua Baris'
                        : 'Filter Hanya yang Bermasalah'}
                    </button>
                  </div>
                  <div className="max-h-32 overflow-y-auto divide-y divide-rose-100 rounded-lg bg-white/90 border border-rose-100">
                    {invalidImportRows.map((row) => (
                      <div
                        key={`err-${row.rowNum}-${row.username}-${row.displayName}`}
                        className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="inline-block font-mono text-[11px] text-rose-500 mr-1.5">
                            #{row.rowNum}
                          </span>
                          <span className="font-semibold text-slate-900">
                            {row.displayName || '(Nama belum diisi)'}
                          </span>
                          {row.unit ? (
                            <span className="text-slate-500 ml-1">· {row.unit}</span>
                          ) : null}
                          {row.username ? (
                            <span className="font-mono text-[11px] text-slate-500 ml-1.5">
                              (@{row.username})
                            </span>
                          ) : null}
                          <span className="text-rose-700 font-medium ml-1.5">— {row.error}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => startEditImportRow(row)}
                          className="shrink-0 px-2.5 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          Perbaiki
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {editingImportRow && (
                <div
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      saveEditImportRow();
                    }
                  }}
                  className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-indigo-900">
                      Perbaiki Data Baris #{editingImportRow.rowNum} —{' '}
                      {editingImportRow.displayName || '(Nama belum diisi)'}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditingImportRow(null)}
                      className="text-xs text-slate-500 hover:text-slate-700 cursor-pointer"
                    >
                      Batal
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Nama *
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.displayName}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, displayName: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Kelas
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.unit || ''}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, unit: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Username *
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.username}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, username: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Password *
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.password}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, password: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        NISN
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.nisn}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, nisn: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        NIS
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.nis}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, nis: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Tempat Lahir
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.birthPlace}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, birthPlace: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-0.5">
                        Tanggal Lahir
                      </label>
                      <input
                        type="text"
                        value={editingImportRow.birthDate}
                        onChange={(e) =>
                          setEditingImportRow({ ...editingImportRow, birthDate: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingImportRow(null)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-white cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={saveEditImportRow}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
                    >
                      Simpan Perubahan
                    </button>
                  </div>
                </div>
              )}

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                  <span>
                    Pratinjau Data ({parsedImportRows.length} baris · {validImportRows.length} siap
                    impor)
                  </span>
                  {invalidImportRows.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowOnlyImportErrors(false)}
                        className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer ${
                          !showOnlyImportErrors
                            ? 'bg-slate-200 text-slate-800'
                            : 'text-slate-500 hover:bg-slate-100'
                        }`}
                      >
                        Semua ({parsedImportRows.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowOnlyImportErrors(true)}
                        className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer ${
                          showOnlyImportErrors
                            ? 'bg-rose-600 text-white'
                            : 'bg-rose-50 text-rose-600 hover:bg-rose-100'
                        }`}
                      >
                        Perlu Diperbaiki ({invalidImportRows.length})
                      </button>
                    </div>
                  )}
                </div>
                <div className="max-h-56 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50/70 text-slate-500 sticky top-0">
                      <tr>
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Nama</th>
                        <th className="px-3 py-2">Kelas</th>
                        <th className="px-3 py-2">NISN</th>
                        <th className="px-3 py-2">NIS</th>
                        <th className="px-3 py-2">Tempat, Tgl Lahir</th>
                        <th className="px-3 py-2">Username</th>
                        <th className="px-3 py-2">Password</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {displayedImportRows.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="px-3 py-6 text-center text-slate-400">
                            Belum ada baris data terdeteksi.
                          </td>
                        </tr>
                      ) : (
                        displayedImportRows.map((row) => (
                          <tr
                            key={`${row.rowNum}-${row.username}-${row.displayName}`}
                            className={row.error ? 'bg-rose-50/40' : ''}
                          >
                            <td className="px-3 py-1.5 text-slate-400 font-mono">{row.rowNum}</td>
                            <td
                              className={`px-3 py-1.5 font-medium ${
                                row.displayName ? 'text-slate-900' : 'text-rose-600 italic'
                              }`}
                            >
                              {row.displayName || '(Nama belum diisi)'}
                            </td>
                            <td className="px-3 py-1.5 text-slate-700">
                              {row.unit || importUnit || '—'}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-600">
                              {row.nisn || '—'}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-600">
                              {row.nis || '—'}
                            </td>
                            <td className="px-3 py-1.5 text-slate-600">
                              {[row.birthPlace, row.birthDate].filter(Boolean).join(', ') || '—'}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-indigo-700">
                              {row.username || '—'}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-slate-600">
                              {row.password ? '••••••' : '—'}
                            </td>
                            <td className="px-3 py-1.5">
                              {row.error ? (
                                <span className="inline-flex items-center gap-1 text-rose-600 font-medium">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  {row.error}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  Siap
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right">
                              <button
                                type="button"
                                onClick={() => startEditImportRow(row)}
                                title={row.error ? 'Perbaiki baris ini' : 'Edit baris ini'}
                                className={`p-1 rounded-md cursor-pointer ${
                                  row.error
                                    ? 'text-rose-600 hover:bg-rose-100'
                                    : 'text-slate-400 hover:text-indigo-600 hover:bg-indigo-50'
                                }`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {importResult && (
                <div
                  className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                    importResult.errors.length > 0
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  }`}
                >
                  <div className="font-semibold">
                    Hasil Impor: {importResult.importedCount} akun berhasil dibuat
                    {importResult.skippedCount > 0 ? `, ${importResult.skippedCount} dilewati` : ''}.
                  </div>
                  {importResult.errors.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 max-h-24 overflow-y-auto">
                      {importResult.errors.map((errMsg, idx) => (
                        <li key={idx}>{errMsg}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="submit"
                  disabled={importing || parsedImportRows.length === 0}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  {importing
                    ? importProgress || 'Mengimpor User...'
                    : validImportRows.length > 0
                      ? `Import & Simpan (${validImportRows.length} User)`
                      : `Periksa & Simpan (${parsedImportRows.length} Baris)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
