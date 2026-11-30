import {
  DEFAULT_BRANDING,
  DEFAULT_GOOGLE_SHEET_ID,
  DEFAULT_GOOGLE_SHEET_URL,
  type AppDataSnapshot,
  type BrandingSettings,
} from '../types';

export interface SheetTableSpec {
  headers: string[];
  rows: (string | number)[][];
}

export function extractSpreadsheetId(sheetUrlOrId: string): string {
  const trimmed = sheetUrlOrId.trim();
  if (!trimmed) return '';
  const match = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(trimmed);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(trimmed)) return trimmed;
  return '';
}

export function normalizeSpreadsheetUrl(sheetUrlOrId: string): string {
  const id = extractSpreadsheetId(sheetUrlOrId);
  if (id) {
    return `https://docs.google.com/spreadsheets/d/${id}/edit`;
  }
  const trimmed = sheetUrlOrId.trim();
  return trimmed || DEFAULT_GOOGLE_SHEET_URL;
}

export function buildDatabaseSheetsMap(
  data: AppDataSnapshot,
  branding: BrandingSettings = DEFAULT_BRANDING,
  spreadsheetId: string = DEFAULT_GOOGLE_SHEET_ID
): Record<string, SheetTableSpec> {
  return {
    Users: {
      headers: [
        'UID',
        'Nama Lengkap',
        'Username',
        'Peran',
        'Kelas / Unit',
        'NISN',
        'NIS',
        'NIP / No. ID',
        'Tempat Lahir',
        'Tanggal Lahir',
        'Bio',
        'Status Aktif',
        'Dibuat',
        'Diperbarui',
      ],
      rows: data.users.map((u) => [
        u.uid,
        u.displayName,
        u.username || '',
        u.role,
        u.unit || '',
        u.nisn || '',
        u.nis || '',
        u.idNumber || '',
        u.birthPlace || '',
        u.birthDate || '',
        u.bio || '',
        u.active ? 'Aktif' : 'Nonaktif',
        u.createdAt || '',
        u.updatedAt || '',
      ]),
    },
    Undangan_User: {
      headers: [
        'ID',
        'Email Google',
        'Nama Lengkap',
        'Username',
        'Peran',
        'Kelas / Unit',
        'NIP / NIS',
        'No. Telepon',
        'Status Aktif',
        'Sudah Diklaim',
        'UID Pengklaim',
        'Diundang Oleh',
        'Dibuat',
        'Diperbarui',
      ],
      rows: (data.invites || []).map((inv) => [
        inv.id,
        inv.email,
        inv.displayName,
        inv.username || '',
        inv.role,
        inv.unit || '',
        inv.idNumber || '',
        inv.phone || '',
        inv.active ? 'Aktif' : 'Nonaktif',
        inv.claimed ? 'Ya' : 'Belum',
        inv.claimedByUid || '',
        inv.invitedBy || '',
        inv.createdAt || '',
        inv.updatedAt || '',
      ]),
    },
    Inventaris: {
      headers: [
        'ID',
        'Kode Aset',
        'Nama Aset',
        'Kategori',
        'Merek',
        'Kondisi',
        'Lokasi',
        'Sumber Dana',
        'Tahun',
        'Jadwal Perawatan',
        'Lab Scope',
        'Dibuat Oleh',
        'Dibuat',
        'Diperbarui',
      ],
      rows: data.assets.map((a) => [
        a.id,
        a.code,
        a.name,
        a.category,
        a.brand,
        a.condition,
        a.location,
        a.fundingSource || '',
        a.procurementYear,
        a.nextMaintenanceDate || '',
        a.labScope || '',
        a.createdBy || '',
        a.createdAt || '',
        a.updatedAt || '',
      ]),
    },
    Peminjaman: {
      headers: [
        'ID',
        'ID Aset',
        'Kode Aset',
        'Nama Aset',
        'UID Pemohon',
        'Peminjam',
        'Peran',
        'Kelas / Unit',
        'Tgl Pinjam',
        'Tgl Kembali',
        'Jam Ke',
        'Jam Pinjam',
        'Jam Kembali',
        'Keperluan',
        'Status',
        'Catatan',
        'Dibuat',
        'Diperbarui',
      ],
      rows: data.loans.map((l) => [
        l.id,
        l.assetId,
        l.assetCode,
        l.assetName,
        l.requesterId,
        l.borrowerName,
        l.borrowerRole,
        l.unit,
        l.borrowDate,
        l.returnDate,
        l.lessonPeriod || '',
        l.borrowTime || '',
        l.returnTime || '',
        l.purpose,
        l.status,
        l.notes || '',
        l.createdAt || '',
        l.updatedAt || '',
      ]),
    },
    Kunci_Aset: {
      headers: ['ID Aset', 'ID Peminjaman', 'UID Pemohon', 'Status Kunci', 'Lab Scope', 'Diperbarui'],
      rows: data.assetLocks.map((lock) => [
        lock.assetId,
        lock.loanId,
        lock.requesterId,
        lock.status,
        lock.labScope,
        lock.updatedAt || '',
      ]),
    },
    Aula_Multimedia: {
      headers: [
        'ID',
        'Ruangan',
        'Tgl Mulai',
        'Tgl Selesai',
        'Jam Mulai',
        'Jam Selesai',
        'Jam Ke',
        'Kegiatan',
        'Penataan',
        'Peserta',
        'Kebutuhan Alat',
        'UID Pemohon',
        'Pemohon',
        'Peran',
        'Kelas / Unit',
        'Status',
        'Catatan',
        'Catatan Admin',
        'Diperbarui',
      ],
      rows: data.schedules.map((s) => [
        s.id,
        s.venue || 'Aula',
        s.date,
        s.endDate || s.date,
        s.startTime,
        s.endTime,
        s.lessonPeriod || '',
        s.activity,
        s.setupType || '',
        s.participantCount ?? 0,
        s.equipmentNeeds || '',
        s.requesterId || '',
        s.requesterName,
        s.requesterRole,
        s.unit,
        s.status,
        s.notes || '',
        s.adminNotes || '',
        s.updatedAt || '',
      ]),
    },
    Pemeliharaan: {
      headers: [
        'ID',
        'ID Aset',
        'Kode Aset',
        'Nama Aset',
        'Keluhan',
        'Tindakan',
        'Teknisi',
        'Tanggal',
        'Status',
        'Kondisi Akhir',
        'Dibuat Oleh',
        'Dibuat',
        'Diperbarui',
      ],
      rows: data.maintenances.map((m) => [
        m.id,
        m.assetId,
        m.assetCode,
        m.assetName,
        m.issue,
        m.actionTaken || '',
        m.technicianName,
        m.maintenanceDate,
        m.status,
        m.resultingCondition,
        m.createdBy || '',
        m.createdAt || '',
        m.updatedAt || '',
      ]),
    },
    Absensi: {
      headers: [
        'ID',
        'UID Pengguna',
        'Tanggal',
        'Jam Masuk',
        'Jam Keluar',
        'Nama Pengunjung',
        'Peran',
        'Kelas / Unit',
        'Kegiatan',
        'Workstation',
        'Catatan',
        'Dibuat',
        'Diperbarui',
      ],
      rows: data.attendances.map((a) => [
        a.id,
        a.userId || '',
        a.date,
        a.checkInTime,
        a.checkOutTime || '',
        a.visitorName,
        a.visitorRole,
        a.unit,
        a.activity,
        a.workstation || '',
        a.notes || '',
        a.createdAt || '',
        a.updatedAt || '',
      ]),
    },
    Pengaturan: {
      headers: ['Kunci', 'Nilai', 'Keterangan'],
      rows: [
        ['appName', branding.appName, 'Nama aplikasi'],
        ['appSubtitle', branding.appSubtitle, 'Subjudul sistem'],
        ['schoolName', branding.schoolName, 'Nama sekolah'],
        ['spreadsheetId', spreadsheetId, 'ID Google Sheet database utama'],
        ['lastExportedAt', new Date().toISOString(), 'Waktu ekspor database terakhir'],
      ],
    },
  };
}

export function buildCodeGsScript(sheetUrl = DEFAULT_GOOGLE_SHEET_URL): string {
  const spreadsheetId = extractSpreadsheetId(sheetUrl) || DEFAULT_GOOGLE_SHEET_ID;
  return `// ============================================================================
// SI-ASET DIGITAL — Google Apps Script (Code.gs)
// Target Spreadsheet ID: ${spreadsheetId}
// Cara pakai:
// 1. Buka Google Sheet -> Ekstensi -> Apps Script (atau script.google.com)
// 2. Jalankan fungsi "setupSpreadsheet" sekali untuk membentuk semua tab database
// 3. Klik Deploy -> New deployment -> Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 4. Salin URL Web App (.../exec) ke menu Laporan di aplikasi.
// ============================================================================

const SPREADSHEET_ID = '${spreadsheetId}';
const DEFAULT_SHEET_TITLE = 'SI-ASET DIGITAL — Database Lengkap';

const DEFAULT_TAB_HEADERS = {
  Users: ['UID', 'Nama Lengkap', 'Username', 'Peran', 'Kelas / Unit', 'NISN', 'NIS', 'NIP / No. ID', 'Tempat Lahir', 'Tanggal Lahir', 'Bio', 'Status Aktif', 'Dibuat', 'Diperbarui'],
  Undangan_User: ['ID', 'Email Google', 'Nama Lengkap', 'Username', 'Peran', 'Kelas / Unit', 'NIP / NIS', 'No. Telepon', 'Status Aktif', 'Sudah Diklaim', 'UID Pengklaim', 'Diundang Oleh', 'Dibuat', 'Diperbarui'],
  Inventaris: ['ID', 'Kode Aset', 'Nama Aset', 'Kategori', 'Merek', 'Kondisi', 'Lokasi', 'Sumber Dana', 'Tahun', 'Jadwal Perawatan', 'Lab Scope', 'Dibuat Oleh', 'Dibuat', 'Diperbarui'],
  Peminjaman: ['ID', 'ID Aset', 'Kode Aset', 'Nama Aset', 'UID Pemohon', 'Peminjam', 'Peran', 'Kelas / Unit', 'Tgl Pinjam', 'Tgl Kembali', 'Jam Ke', 'Jam Pinjam', 'Jam Kembali', 'Keperluan', 'Status', 'Catatan', 'Dibuat', 'Diperbarui'],
  Kunci_Aset: ['ID Aset', 'ID Peminjaman', 'UID Pemohon', 'Status Kunci', 'Lab Scope', 'Diperbarui'],
  Aula_Multimedia: ['ID', 'Ruangan', 'Tgl Mulai', 'Tgl Selesai', 'Jam Mulai', 'Jam Selesai', 'Jam Ke', 'Kegiatan', 'Penataan', 'Peserta', 'Kebutuhan Alat', 'UID Pemohon', 'Pemohon', 'Peran', 'Kelas / Unit', 'Status', 'Catatan', 'Catatan Admin', 'Diperbarui'],
  Pemeliharaan: ['ID', 'ID Aset', 'Kode Aset', 'Nama Aset', 'Keluhan', 'Tindakan', 'Teknisi', 'Tanggal', 'Status', 'Kondisi Akhir', 'Dibuat Oleh', 'Dibuat', 'Diperbarui'],
  Absensi: ['ID', 'UID Pengguna', 'Tanggal', 'Jam Masuk', 'Jam Keluar', 'Nama Pengunjung', 'Peran', 'Kelas / Unit', 'Kegiatan', 'Workstation', 'Catatan', 'Dibuat', 'Diperbarui'],
  Pengaturan: ['Kunci', 'Nilai', 'Keterangan'],
};

function getTargetSpreadsheet_() {
  if (SPREADSHEET_ID) {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    return active;
  }
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty('AUTO_SPREADSHEET_ID');
  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (e) {
      // Fallback create new spreadsheet if old one was deleted
    }
  }
  const created = SpreadsheetApp.create(DEFAULT_SHEET_TITLE);
  props.setProperty('AUTO_SPREADSHEET_ID', created.getId());
  return created;
}

function setupSpreadsheet() {
  const ss = getTargetSpreadsheet_();
  Object.keys(DEFAULT_TAB_HEADERS).forEach(function (tabName) {
    writeFormattedSheet_(ss, tabName, DEFAULT_TAB_HEADERS[tabName], []);
  });
  updateSummarySheet_(ss, {}, new Date().toISOString());
  Logger.log('Google Sheet database siap digunakan: ' + ss.getUrl());
  return ss.getUrl();
}

function doGet() {
  const ss = getTargetSpreadsheet_();
  return ContentService.createTextOutput(
    JSON.stringify({
      ok: true,
      message: 'SI-ASET Google Sheet Database Web App aktif.',
      sheetId: ss.getId(),
      sheetUrl: ss.getUrl(),
    })
  ).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const payload = JSON.parse(rawBody);
    const sheets = payload && payload.sheets ? payload.sheets : {};
    const ss = getTargetSpreadsheet_();
    const counts = {};
    const syncedAt = new Date().toISOString();

    Object.keys(sheets).forEach(function (sheetName) {
      const cfg = sheets[sheetName];
      if (!cfg || !Array.isArray(cfg.headers) || !Array.isArray(cfg.rows)) return;
      writeFormattedSheet_(ss, sheetName, cfg.headers, cfg.rows);
      counts[sheetName] = cfg.rows.length;
    });

    updateSummarySheet_(ss, counts, syncedAt);

    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        syncedAt: syncedAt,
        sheetId: ss.getId(),
        sheetUrl: ss.getUrl(),
        counts: counts,
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function writeFormattedSheet_(ss, sheetName, headers, rows) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }

  const colCount = headers.length;
  if (colCount === 0) return;

  const textRows = rows.map(function (row) {
    return headers.map(function (_, idx) {
      const val = idx < row.length ? row[idx] : '';
      return val === null || val === undefined ? '' : val;
    });
  });

  const values = [headers].concat(textRows);
  sheet.clear();

  sheet.getRange(1, 1, values.length, colCount).setNumberFormat('@');
  sheet.getRange(1, 1, values.length, colCount).setValues(values);

  const headerRange = sheet.getRange(1, 1, 1, colCount);
  headerRange
    .setBackground('#0f766e')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setVerticalAlignment('middle');
  sheet.setRowHeight(1, 28);
  sheet.setFrozenRows(1);

  const fullRange = sheet.getRange(1, 1, values.length, colCount);
  fullRange.setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);
  if (textRows.length > 0) {
    const dataRange = sheet.getRange(2, 1, textRows.length, colCount);
    dataRange.setVerticalAlignment('middle').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
    for (let r = 0; r < textRows.length; r++) {
      if (r % 2 === 1) {
        sheet.getRange(r + 2, 1, 1, colCount).setBackground('#f8fafc');
      }
    }
  }

  sheet.autoResizeColumns(1, colCount);
  for (let c = 1; c <= colCount; c++) {
    const currentWidth = sheet.getColumnWidth(c);
    sheet.setColumnWidth(c, Math.min(360, Math.max(100, currentWidth + 16)));
  }
}

function updateSummarySheet_(ss, counts, syncedAt) {
  let summary = ss.getSheetByName('Ringkasan');
  if (!summary) {
    summary = ss.insertSheet('Ringkasan', 0);
  }

  const tabs = Object.keys(DEFAULT_TAB_HEADERS);
  const rows = [
    ['SI-ASET DIGITAL — Database Google Sheet', '', ''],
    ['Terakhir Sinkron', syncedAt, ''],
    ['', '', ''],
    ['Nama Tabel (Tab)', 'Jumlah Baris Tersinkron', 'Formula Live di Sheet'],
  ].concat(
    tabs.map(function (tabName) {
      return [
        tabName,
        counts[tabName] !== undefined ? counts[tabName] : 0,
        '=MAX(0, COUNTA(' + tabName + '!A:A)-1)',
      ];
    })
  );

  summary.clear();
  summary.getRange(1, 1, rows.length, 3).setValues(rows);
  summary.getRange(1, 1, 1, 3).merge().setBackground('#1e3a8a').setFontColor('#ffffff').setFontWeight('bold').setFontSize(12);
  summary.getRange(4, 1, 1, 3).setBackground('#e2e8f0').setFontWeight('bold');
  summary.getRange(4, 1, tabs.length + 1, 3).setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);
  summary.autoResizeColumns(1, 3);
  summary.setColumnWidth(1, 220);
  summary.setColumnWidth(2, 170);
  summary.setColumnWidth(3, 250);
}
`;
}

export function buildGoogleSheetSyncPayload(
  data: AppDataSnapshot,
  branding: BrandingSettings = DEFAULT_BRANDING,
  spreadsheetId: string = DEFAULT_GOOGLE_SHEET_ID
) {
  return {
    app: 'SI-ASET DIGITAL',
    exportedAt: new Date().toISOString(),
    sheets: buildDatabaseSheetsMap(data, branding, spreadsheetId),
  };
}

export function computeSnapshotSyncSignature(data: AppDataSnapshot): string {
  const maxUpdated = (items: Array<{ updatedAt?: string }>) =>
    items.reduce((acc, item) => (item.updatedAt && item.updatedAt > acc ? item.updatedAt : acc), '');
  return [
    data.users.length,
    maxUpdated(data.users),
    (data.invites || []).length,
    maxUpdated(data.invites || []),
    data.assets.length,
    maxUpdated(data.assets),
    data.loans.length,
    maxUpdated(data.loans),
    data.assetLocks.length,
    maxUpdated(data.assetLocks),
    data.schedules.length,
    maxUpdated(data.schedules),
    data.maintenances.length,
    maxUpdated(data.maintenances),
    data.attendances.length,
    maxUpdated(data.attendances),
  ].join('|');
}

export async function syncSnapshotToGoogleSheet(
  rawWebAppUrl: string,
  data: AppDataSnapshot,
  branding: BrandingSettings = DEFAULT_BRANDING,
  spreadsheetId: string = DEFAULT_GOOGLE_SHEET_ID
): Promise<{ ok: boolean; syncedAt: string; sheetUrl?: string; counts: Record<string, number> }> {
  const webAppUrl = rawWebAppUrl.trim();
  if (!webAppUrl) {
    throw new Error('URL Web App Code.gs belum diisi.');
  }
  if (/^https:\/\/docs\.google\.com\/spreadsheets\//i.test(webAppUrl)) {
    throw new Error(
      'Link spreadsheet langsung tidak bisa menerima data lewat kolom URL Web App. Gunakan tombol "Hubungkan Google & Sinkron Langsung" atau deploy Code.gs terlebih dahulu.'
    );
  }
  if (!/^https:\/\/script\.google\.com\/macros\/.+/i.test(webAppUrl)) {
    throw new Error(
      'URL Web App Code.gs harus berawalan https://script.google.com/macros/...'
    );
  }

  const payload = buildGoogleSheetSyncPayload(data, branding, spreadsheetId);
  let response: Response;
  try {
    response = await fetch(webAppUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
      redirect: 'follow',
    });
  } catch {
    throw new Error(
      'Gagal terhubung ke Web App Code.gs. Pastikan sudah di-deploy sebagai Web App dengan akses "Siapa saja (Anyone)".'
    );
  }

  if (!response.ok) {
    throw new Error(`Web App Code.gs mengembalikan status ${response.status}.`);
  }

  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as {
      ok?: boolean;
      error?: string;
      syncedAt?: string;
      sheetUrl?: string;
      counts?: Record<string, number>;
    };
    if (parsed.ok === false) {
      throw new Error(parsed.error || 'Code.gs gagal menulis data ke Google Sheet.');
    }
    return {
      ok: true,
      syncedAt: parsed.syncedAt || new Date().toISOString(),
      sheetUrl: typeof parsed.sheetUrl === 'string' ? parsed.sheetUrl : undefined,
      counts: parsed.counts || {},
    };
  } catch (err) {
    if (err instanceof Error && err.message.includes('Code.gs')) {
      throw err;
    }
    throw new Error(
      'Respons dari URL tersebut bukan JSON dari Code.gs. Pastikan Anda memakai URL Deploy Web App (/exec) dengan akses "Siapa saja (Anyone)".'
    );
  }
}
