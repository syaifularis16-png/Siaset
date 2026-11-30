import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { auth, getSecondaryAuth } from './firebase';
import { buildDatabaseSheetsMap, extractSpreadsheetId } from './googleSheetSync';
import {
  DEFAULT_BRANDING,
  DEFAULT_GOOGLE_SHEET_ID,
  type AppDataSnapshot,
  type BrandingSettings,
} from '../types';

export const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'] as const;

export interface GoogleSheetTabMeta {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
}

export interface GoogleSpreadsheetInfo {
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  sheets: GoogleSheetTabMeta[];
}

export interface GoogleSheetSyncResult {
  ok: true;
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  syncedAt: string;
  counts: Record<string, number>;
  tabNames: string[];
}

// Strict in-memory token cache (never stored in localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let cachedConnectedEmail: string | null = null;
const authListeners = new Set<() => void>();
let primaryAuthWatcherAttached = false;

function notifyAuthListeners() {
  authListeners.forEach((cb) => cb());
}

function clearInMemoryToken() {
  if (cachedAccessToken !== null || cachedConnectedEmail !== null) {
    cachedAccessToken = null;
    cachedConnectedEmail = null;
    notifyAuthListeners();
  }
}

function ensurePrimaryAuthWatcher() {
  if (primaryAuthWatcherAttached || typeof window === 'undefined') return;
  primaryAuthWatcherAttached = true;
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      clearInMemoryToken();
    }
  });
}

export function subscribeGoogleSheetsAuth(listener: () => void): () => void {
  ensurePrimaryAuthWatcher();
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

export function getGoogleSheetsSession(): {
  connected: boolean;
  email: string | null;
} {
  ensurePrimaryAuthWatcher();
  return {
    connected: Boolean(cachedAccessToken),
    email: cachedConnectedEmail,
  };
}

export async function connectGoogleSheetsAccount(): Promise<{
  email: string;
  accessToken: string;
}> {
  ensurePrimaryAuthWatcher();
  const sheetsAuth = getSecondaryAuth('google-sheets-oauth');
  const provider = new GoogleAuthProvider();
  SCOPES.forEach((scope) => provider.addScope(scope));
  provider.setCustomParameters({
    prompt: 'consent select_account',
  });

  const result = await signInWithPopup(sheetsAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Token akses Google Sheets tidak diperoleh dari jendela masuk Google.');
  }

  cachedAccessToken = credential.accessToken;
  cachedConnectedEmail = result.user.email || result.user.displayName || 'Akun Google Terhubung';
  notifyAuthListeners();

  return {
    email: cachedConnectedEmail,
    accessToken: cachedAccessToken,
  };
}

export async function disconnectGoogleSheetsAccount(): Promise<void> {
  clearInMemoryToken();
  try {
    const sheetsAuth = getSecondaryAuth('google-sheets-oauth');
    await signOut(sheetsAuth);
  } catch {
    // Ignore secondary sign-out errors
  }
}

async function sheetsFetch<T>(url: string, init?: RequestInit): Promise<T> {
  if (!cachedAccessToken) {
    throw new Error('Silakan masuk dengan Google terlebih dahulu untuk mengakses Google Sheets.');
  }

  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${cachedAccessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  if (res.status === 401) {
    clearInMemoryToken();
    throw new Error(
      'Sesi izin Google Sheets telah berakhir. Silakan klik "Sign in with Google" lagi.'
    );
  }

  if (!res.ok) {
    let detail = `Status ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) {
        detail = errBody.error.message;
      }
    } catch {
      // Ignore JSON parse fallback
    }
    if (res.status === 403) {
      throw new Error(
        `Akses ditolak ke Google Sheet (${detail}). Pastikan akun Google Anda memiliki izin Editor pada spreadsheet ini.`
      );
    }
    if (res.status === 404) {
      throw new Error('Google Sheet dengan ID tersebut tidak ditemukan atau tidak dapat diakses.');
    }
    throw new Error(`Gagal mengakses Google Sheets API: ${detail}`);
  }

  return (await res.json()) as T;
}

export function resolveTargetSpreadsheetId(sheetUrlOrId?: string): string {
  return extractSpreadsheetId(sheetUrlOrId || '') || DEFAULT_GOOGLE_SHEET_ID;
}

export async function inspectGoogleSpreadsheet(
  sheetUrlOrId?: string
): Promise<GoogleSpreadsheetInfo> {
  const spreadsheetId = resolveTargetSpreadsheetId(sheetUrlOrId);
  const raw = await sheetsFetch<{
    spreadsheetId: string;
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
        index?: number;
        gridProperties?: { rowCount?: number; columnCount?: number };
      };
    }>;
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets(properties(sheetId,title,index,gridProperties))`
  );

  return {
    spreadsheetId: raw.spreadsheetId || spreadsheetId,
    spreadsheetUrl:
      raw.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    title: raw.properties?.title || 'Google Spreadsheet',
    sheets: (raw.sheets || []).map((s, idx) => ({
      sheetId: s.properties?.sheetId ?? 0,
      title: s.properties?.title || `Tab ${idx + 1}`,
      index: s.properties?.index ?? idx,
      rowCount: s.properties?.gridProperties?.rowCount ?? 0,
      columnCount: s.properties?.gridProperties?.columnCount ?? 0,
    })),
  };
}

export async function readGoogleSheetTabRows(
  sheetUrlOrId: string,
  tabTitle: string,
  maxRows = 30
): Promise<string[][]> {
  const spreadsheetId = resolveTargetSpreadsheetId(sheetUrlOrId);
  const escapedTitle = `'${tabTitle.replace(/'/g, "''")}'`;
  const range = `${escapedTitle}!A1:Z${Math.max(1, maxRows)}`;
  const res = await sheetsFetch<{ values?: string[][] }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`
  );
  return Array.isArray(res.values) ? res.values : [];
}

function escapeSheetTitleForA1(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export async function syncDatabaseToGoogleSheetApi(
  sheetUrlOrId: string,
  data: AppDataSnapshot,
  branding: BrandingSettings = DEFAULT_BRANDING
): Promise<GoogleSheetSyncResult> {
  const spreadsheetId = resolveTargetSpreadsheetId(sheetUrlOrId);
  const syncedAt = new Date().toISOString();
  const tablesMap = buildDatabaseSheetsMap(data, branding, spreadsheetId);
  const dataTabNames = Object.keys(tablesMap);
  const desiredTabNames = ['Ringkasan', ...dataTabNames];

  // 1. Always fetch existing spreadsheet metadata first (never assume "Sheet1")
  let info = await inspectGoogleSpreadsheet(spreadsheetId);
  const existingTitles = new Set(info.sheets.map((s) => s.title));

  // 2. Create any missing database tabs
  const missingTabs = desiredTabNames.filter((name) => !existingTitles.has(name));
  if (missingTabs.length > 0) {
    const addRequests = missingTabs.map((title) => ({
      addSheet: {
        properties: {
          title,
          index: title === 'Ringkasan' ? 0 : undefined,
          gridProperties: {
            frozenRowCount: title === 'Ringkasan' ? 4 : 1,
          },
        },
      },
    }));
    await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({ requests: addRequests }),
      }
    );
    info = await inspectGoogleSpreadsheet(spreadsheetId);
  }

  const sheetIdByTitle = new Map<string, number>();
  info.sheets.forEach((s) => {
    sheetIdByTitle.set(s.title, s.sheetId);
  });

  // 3. Clear old rows from all managed database tabs
  await sheetsFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchClear`,
    {
      method: 'POST',
      body: JSON.stringify({
        ranges: desiredTabNames.map((name) => `${escapeSheetTitleForA1(name)}!A:Z`),
      }),
    }
  );

  // 4. Write all 9 database tables in RAW mode (preserves NISN/NIS/Kode Aset leading zeros)
  const counts: Record<string, number> = {};
  const rawValueData = dataTabNames.map((tabName) => {
    const table = tablesMap[tabName];
    counts[tabName] = table.rows.length;
    const normalizedRows = table.rows.map((row) =>
      table.headers.map((_, idx) => {
        const v = idx < row.length ? row[idx] : '';
        return v === null || v === undefined ? '' : String(v);
      })
    );
    return {
      range: `${escapeSheetTitleForA1(tabName)}!A1`,
      majorDimension: 'ROWS',
      values: [table.headers, ...normalizedRows],
    };
  });

  await sheetsFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: rawValueData,
      }),
    }
  );

  // 5. Write Ringkasan summary tab in USER_ENTERED mode so live COUNTA formulas evaluate
  const summaryRows: (string | number)[][] = [
    [`${branding.appName} — Database Google Sheet (${branding.schoolName})`, '', '', ''],
    ['Spreadsheet ID', spreadsheetId, '', ''],
    ['Terakhir Sinkron', syncedAt, '', ''],
    ['', '', '', ''],
    ['Nama Tabel (Tab)', 'Jumlah Data Tersinkron', 'Formula Live di Sheet', 'Keterangan'],
    ...dataTabNames.map((tabName) => [
      tabName,
      counts[tabName] ?? 0,
      `=MAX(0, COUNTA(${escapeSheetTitleForA1(tabName)}!A:A)-1)`,
      `Tabel ${tabName.replace(/_/g, ' ')}`,
    ]),
  ];

  await sheetsFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          {
            range: `${escapeSheetTitleForA1('Ringkasan')}!A1`,
            majorDimension: 'ROWS',
            values: summaryRows,
          },
        ],
      }),
    }
  );

  // 6. Apply table styling (frozen headers, teal headers, borders, auto-fit columns)
  const formatRequests: Record<string, unknown>[] = [];
  const ringkasanSheetId = sheetIdByTitle.get('Ringkasan');
  if (ringkasanSheetId !== undefined) {
    formatRequests.push(
      {
        updateSheetProperties: {
          properties: {
            sheetId: ringkasanSheetId,
            index: 0,
            gridProperties: { frozenRowCount: 5 },
          },
          fields: 'index,gridProperties.frozenRowCount',
        },
      },
      {
        mergeCells: {
          range: {
            sheetId: ringkasanSheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          mergeType: 'MERGE_ALL',
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: ringkasanSheetId,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.118, green: 0.227, blue: 0.541 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
                fontSize: 12,
              },
              verticalAlignment: 'MIDDLE',
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment)',
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: ringkasanSheetId,
            startRowIndex: 4,
            endRowIndex: 5,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.886, green: 0.91, blue: 0.941 },
              textFormat: { bold: true },
              verticalAlignment: 'MIDDLE',
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment)',
        },
      },
      {
        updateBorders: {
          range: {
            sheetId: ringkasanSheetId,
            startRowIndex: 4,
            endRowIndex: 5 + dataTabNames.length,
            startColumnIndex: 0,
            endColumnIndex: 4,
          },
          top: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          bottom: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          left: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          right: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          innerHorizontal: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          innerVertical: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
        },
      },
      {
        autoResizeDimensions: {
          dimensions: {
            sheetId: ringkasanSheetId,
            dimension: 'COLUMNS',
            startIndex: 0,
            endIndex: 4,
          },
        },
      }
    );
  }

  dataTabNames.forEach((tabName) => {
    const sid = sheetIdByTitle.get(tabName);
    if (sid === undefined) return;
    const table = tablesMap[tabName];
    const colCount = table.headers.length;
    const totalRows = Math.max(2, table.rows.length + 1);
    formatRequests.push(
      {
        updateSheetProperties: {
          properties: {
            sheetId: sid,
            gridProperties: { frozenRowCount: 1 },
          },
          fields: 'gridProperties.frozenRowCount',
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: sid,
            startRowIndex: 0,
            endRowIndex: 1,
            startColumnIndex: 0,
            endColumnIndex: colCount,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.059, green: 0.463, blue: 0.431 },
              textFormat: {
                foregroundColor: { red: 1, green: 1, blue: 1 },
                bold: true,
              },
              verticalAlignment: 'MIDDLE',
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment)',
        },
      },
      {
        repeatCell: {
          range: {
            sheetId: sid,
            startRowIndex: 1,
            endRowIndex: totalRows,
            startColumnIndex: 0,
            endColumnIndex: colCount,
          },
          cell: {
            userEnteredFormat: {
              numberFormat: { type: 'TEXT', pattern: '@' },
              verticalAlignment: 'MIDDLE',
            },
          },
          fields: 'userEnteredFormat(numberFormat,verticalAlignment)',
        },
      },
      {
        updateBorders: {
          range: {
            sheetId: sid,
            startRowIndex: 0,
            endRowIndex: totalRows,
            startColumnIndex: 0,
            endColumnIndex: colCount,
          },
          top: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          bottom: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          left: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          right: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          innerHorizontal: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
          innerVertical: { style: 'SOLID', color: { red: 0.796, green: 0.835, blue: 0.882 } },
        },
      },
      {
        autoResizeDimensions: {
          dimensions: {
            sheetId: sid,
            dimension: 'COLUMNS',
            startIndex: 0,
            endIndex: colCount,
          },
        },
      }
    );
  });

  if (formatRequests.length > 0) {
    await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({ requests: formatRequests }),
      }
    );
  }

  return {
    ok: true,
    spreadsheetId: info.spreadsheetId,
    spreadsheetUrl: info.spreadsheetUrl,
    title: info.title,
    syncedAt,
    counts,
    tabNames: desiredTabNames,
  };
}
