import type { AppDataSnapshot } from '../types';

export function extractSpreadsheetId(sheetUrl: string): string {
  const match = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(sheetUrl.trim());
  return match ? match[1] : '';
}

export function buildCodeGsScript(sheetUrl = ''): string {
  const spreadsheetId = extractSpreadsheetId(sheetUrl);
  return `// Tempel kode ini di Google Sheet -> Ekstensi -> Apps Script (Code.gs)
// Lalu klik Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone)
const SPREADSHEET_ID = '${spreadsheetId}';

function getTargetSpreadsheet_() {
  if (SPREADSHEET_ID) {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

function doGet() {
  return ContentService.createTextOutput(
    JSON.stringify({ ok: true, message: 'SI-ASET Google Sheet Sync Web App aktif.' })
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

    Object.keys(sheets).forEach(function (sheetName) {
      const cfg = sheets[sheetName];
      if (!cfg || !Array.isArray(cfg.headers) || !Array.isArray(cfg.rows)) return;

      let sheet = ss.getSheetByName(sheetName);
      if (!sheet) {
        sheet = ss.insertSheet(sheetName);
      }

      const values = [cfg.headers].concat(cfg.rows);
      sheet.clearContents();
      if (values.length > 0 && cfg.headers.length > 0) {
        sheet.getRange(1, 1, values.length, cfg.headers.length).setValues(values);
        sheet.getRange(1, 1, 1, cfg.headers.length).setFontWeight('bold');
        sheet.setFrozenRows(1);
      }
      counts[sheetName] = cfg.rows.length;
    });

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, syncedAt: new Date().toISOString(), counts: counts })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}
`;
}

export function buildGoogleSheetSyncPayload(data: AppDataSnapshot) {
  return {
    app: 'SI-ASET DIGITAL',
    exportedAt: new Date().toISOString(),
    sheets: {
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
          'Status Aktif',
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
          u.active ? 'Aktif' : 'Nonaktif',
          u.updatedAt || '',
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
          a.updatedAt || '',
        ]),
      },
      Peminjaman: {
        headers: [
          'ID',
          'Kode Aset',
          'Nama Aset',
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
          'Diperbarui',
        ],
        rows: data.loans.map((l) => [
          l.id,
          l.assetCode,
          l.assetName,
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
          l.updatedAt || '',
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
          'Kode Aset',
          'Nama Aset',
          'Keluhan',
          'Tindakan',
          'Teknisi',
          'Tanggal',
          'Status',
          'Kondisi Akhir',
          'Diperbarui',
        ],
        rows: data.maintenances.map((m) => [
          m.id,
          m.assetCode,
          m.assetName,
          m.issue,
          m.actionTaken || '',
          m.technicianName,
          m.maintenanceDate,
          m.status,
          m.resultingCondition,
          m.updatedAt || '',
        ]),
      },
      Absensi: {
        headers: [
          'ID',
          'Tanggal',
          'Jam Masuk',
          'Jam Keluar',
          'Nama Pengunjung',
          'Peran',
          'Kelas / Unit',
          'Kegiatan',
          'Workstation',
          'Catatan',
          'Diperbarui',
        ],
        rows: data.attendances.map((a) => [
          a.id,
          a.date,
          a.checkInTime,
          a.checkOutTime || '',
          a.visitorName,
          a.visitorRole,
          a.unit,
          a.activity,
          a.workstation || '',
          a.notes || '',
          a.updatedAt || '',
        ]),
      },
    },
  };
}

export function computeSnapshotSyncSignature(data: AppDataSnapshot): string {
  const maxUpdated = (items: Array<{ updatedAt?: string }>) =>
    items.reduce((acc, item) => (item.updatedAt && item.updatedAt > acc ? item.updatedAt : acc), '');
  return [
    data.users.length,
    maxUpdated(data.users),
    data.assets.length,
    maxUpdated(data.assets),
    data.loans.length,
    maxUpdated(data.loans),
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
  data: AppDataSnapshot
): Promise<{ ok: boolean; syncedAt: string; counts: Record<string, number> }> {
  const webAppUrl = rawWebAppUrl.trim();
  if (!webAppUrl) {
    throw new Error('URL Web App Code.gs belum diisi.');
  }
  if (/^https:\/\/docs\.google\.com\/spreadsheets\//i.test(webAppUrl)) {
    throw new Error(
      'Link spreadsheet langsung tidak bisa menerima data. Tempelkan link Google Sheet di kolom "Link Google Sheet", lalu deploy Code.gs sebagai Web App dan tempelkan URL .../exec di kolom "URL Web App Code.gs".'
    );
  }
  if (!/^https:\/\/script\.google\.com\/macros\/.+/i.test(webAppUrl)) {
    throw new Error(
      'URL Web App Code.gs harus berawalan https://script.google.com/macros/...'
    );
  }

  const payload = buildGoogleSheetSyncPayload(data);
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
      counts?: Record<string, number>;
    };
    if (parsed.ok === false) {
      throw new Error(parsed.error || 'Code.gs gagal menulis data ke Google Sheet.');
    }
    return {
      ok: true,
      syncedAt: parsed.syncedAt || new Date().toISOString(),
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
