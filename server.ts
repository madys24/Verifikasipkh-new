import express from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { createServer as createViteServer } from 'vite';

dotenv.config();

const PORT =
  process.env.NODE_ENV === 'production' ? Number(process.env.PORT || 3000) : 3000;
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';

const SPREADSHEET_TITLE = 'Database_Verifikasi_PKH_Baki';
const ARSIP_FOLDER_NAME = 'Arsip_Formulir_Kesehatan_PKH';
const FOTO_FOLDER_NAME = 'Foto_Kegiatan_KPM';

const SHEET_HEADERS: Record<string, string[]> = {
  Tahap: [
    'ID',
    'Dibuat',
    'KodeTahap',
    'NamaTahap',
    'Tahun',
    'NomorTahap',
    'Bulan1',
    'Bulan2',
    'Bulan3',
    'PeriodeLabel',
    'TanggalTtdDefault',
    'StatusAktif',
    'StatusBuka',
  ],
  RekonKesehatan: [
    'ID',
    'Dibuat',
    'KodeTahap',
    'NOKK',
    'NAMA_PENERIMA',
    'NIK',
    'PENYALURAN_OLEH',
    'BANSOS',
    'PROP_NAME',
    'KAB_NAME',
    'KEC_NAME',
    'KEL_NAME',
    'ALAMAT',
    'RT',
    'RW',
    'status',
    'kode_batch_penyaluran',
    'AK',
    'KOMPONEN',
    'AUD',
    'SD',
    'SMP',
    'SMA',
    'DISABILITAS',
    'LANSIA',
    'HAMIL',
    'HAM',
    'NOMINAL',
    'Desa',
    'Pendamping',
    'DIPERBARUI',
  ],
  AnggotaKesehatan: [
    'ID',
    'Dibuat',
    'KodeTahap',
    'KpmID',
    'NOKK',
    'Desa',
    'Pendamping',
    'Kategori',
    'NamaAnggota',
    'NIK',
    'StatusLengkap',
    'Diperbarui',
    'DiperbaruiOleh',
  ],
  FotoKegiatan: [
    'ID',
    'Dibuat',
    'KodeTahap',
    'Tanggal',
    'BulanVerifikasi',
    'KpmID',
    'Desa',
    'NoKK',
    'NamaPengurus',
    'NamaAnggota',
    'Kategori',
    'JenisKegiatan',
    'Catatan',
    'Foto',
    'StatusVerifikasi',
    'DiverifikasiOleh',
    'CatatanPetugas',
    'TanggalVerifikasi',
  ],
  LogVerifikasi: [
    'ID',
    'Dibuat',
    'KodeTahap',
    'Waktu',
    'Desa',
    'Pendamping',
    'Faskes',
    'Kategori',
    'JumlahJiwa',
    'FileDriveUrl',
    'DibuatOleh',
  ],
  Pendamping: ['ID', 'Dibuat', 'NamaPendamping', 'Status'],
  Pengguna: [
    'ID',
    'Dibuat',
    'Username',
    'Password',
    'NamaLengkap',
    'Role',
    'NamaPendamping',
    'Status',
  ],
};

const REQUIRED_SHEETS = Object.keys(SHEET_HEADERS);

const DEFAULT_PENDAMPING = [
  'Pendamping 1',
  'Pendamping 2',
  'Pendamping 3',
  'Pendamping 4',
  'Pendamping 5',
  'Pendamping 6',
];

const DEFAULT_DESA_LIST = [
  'Bakipandeyan',
  'Bentakan',
  'Duwet',
  'Gedongan',
  'Gentan',
  'Jetis',
  'Kadilangu',
  'Kudu',
  'Mancasan',
  'Menuran',
  'Ngrombo',
  'Purbayan',
  'Siwal',
  'Waru',
];

interface SessionData {
  token: string;
  userId: string;
  username: string;
  namaLengkap: string;
  role: 'Admin' | 'Pendamping';
  namaPendamping: string;
  spreadsheetId: string;
  createdAt: number;
}

interface PublicBridge {
  spreadsheetId: string;
  workspaceToken: string;
  updatedAt: number;
}

// In-memory runtime stores (never persisted to disk or logged)
const sessions = new Map<string, SessionData>();
let publicBridge: PublicBridge | null = null;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface ServiceAccountCreds {
  clientEmail: string;
  privateKey: string;
}

const SERVICE_ACCOUNT_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
].join(' ');

let saTokenCache: { token: string; expiresAt: number } | null = null;
let saTokenPromise: Promise<string> | null = null;

function isValidGoogleResourceId(raw: string | undefined | null): raw is string {
  return Boolean(raw && /^[a-zA-Z0-9_-]{10,120}$/.test(raw.trim()));
}

function getDefaultSpreadsheetId(): string | null {
  const raw = String(process.env.DEFAULT_SPREADSHEET_ID || '').trim();
  return isValidGoogleResourceId(raw) ? raw : null;
}

function getConfiguredDriveFolderId(envName: string): string | null {
  const raw = String(process.env[envName] || '').trim();
  return isValidGoogleResourceId(raw) ? raw : null;
}

function loadServiceAccountCreds(): ServiceAccountCreds | null {
  const rawJson = String(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const decoded = rawJson.startsWith('{')
        ? rawJson
        : Buffer.from(rawJson, 'base64').toString('utf-8');
      const parsed = JSON.parse(decoded) as {
        client_email?: unknown;
        private_key?: unknown;
      };
      const clientEmail = String(parsed.client_email || '').trim();
      const privateKey = String(parsed.private_key || '').replace(/\\n/g, '\n').trim();
      if (clientEmail && privateKey.includes('BEGIN') && privateKey.includes('PRIVATE KEY')) {
        return { clientEmail, privateKey };
      }
    } catch {
      // Malformed env value — treat as unconfigured without logging secrets
      return null;
    }
  }

  const email = String(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const key = String(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '')
    .replace(/\\n/g, '\n')
    .trim();
  if (email && key.includes('BEGIN') && key.includes('PRIVATE KEY')) {
    return { clientEmail: email, privateKey: key };
  }
  return null;
}

function isServiceAccountMode(): boolean {
  return Boolean(loadServiceAccountCreds() && getDefaultSpreadsheetId());
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function formatGoogleError(txt: string): string {
  const trimmed = String(txt || '').trim();
  if (!trimmed) return 'Respons kosong dari Google API';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: string | { message?: string; status?: string };
      error_description?: string;
    };
    if (typeof parsed.error === 'string') {
      return (parsed.error_description || parsed.error).replace(/\s+/g, ' ').slice(0, 180);
    }
    if (parsed.error?.message) {
      return String(parsed.error.message).replace(/\s+/g, ' ').slice(0, 180);
    }
  } catch {
    // Not JSON — collapse newlines cleanly
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, 180);
}

async function getServiceAccountAccessToken(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && saTokenCache && now < saTokenCache.expiresAt - 60_000) {
    return saTokenCache.token;
  }
  if (forceRefresh) {
    saTokenCache = null;
  }
  if (saTokenPromise) {
    return saTokenPromise;
  }

  const creds = loadServiceAccountCreds();
  if (!creds) {
    const err: Error & { status?: number } = new Error(
      'Kredensial Google Service Account belum dikonfigurasi pada server.'
    );
    err.status = 500;
    throw err;
  }

  saTokenPromise = (async () => {
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + 3600;
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64UrlEncode(
      JSON.stringify({
        iss: creds.clientEmail,
        scope: SERVICE_ACCOUNT_SCOPES,
        aud: 'https://oauth2.googleapis.com/token',
        iat,
        exp,
      })
    );
    const unsignedJwt = `${header}.${claimSet}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsignedJwt);
    signer.end();
    const signature = base64UrlEncode(signer.sign(creds.privateKey));
    const assertion = `${unsignedJwt}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(
        `Gagal mendapatkan token Service Account Google (${res.status}): ${formatGoogleError(txt)}`
      );
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) {
      throw new Error('Respons token Google Service Account tidak valid.');
    }
    const ttlMs = Math.max(60, Number(json.expires_in || 3600)) * 1000;
    saTokenCache = { token: json.access_token, expiresAt: Date.now() + ttlMs };
    return json.access_token;
  })();

  try {
    return await saTokenPromise;
  } finally {
    saTokenPromise = null;
  }
}

async function getActiveBridge(): Promise<{ spreadsheetId: string; workspaceToken: string } | null> {
  if (isServiceAccountMode()) {
    const defaultSheetId = getDefaultSpreadsheetId()!;
    const workspaceToken = await getServiceAccountAccessToken();
    return { spreadsheetId: defaultSheetId, workspaceToken };
  }
  if (!publicBridge) return null;
  return { spreadsheetId: publicBridge.spreadsheetId, workspaceToken: publicBridge.workspaceToken };
}

function classifyBridgeError(
  err: unknown
): 'permission_denied' | 'api_disabled' | 'not_found' | 'missing_sheets' | 'error' {
  const e = err as (Error & { status?: number }) | null;
  const msg = String(e?.message || '');
  if (msg.includes('SERVICE_DISABLED') || msg.includes('API belum diaktifkan')) {
    return 'api_disabled';
  }
  if (e?.status === 403 || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return 'permission_denied';
  }
  if (msg.includes('Unable to parse range') || msg.includes('belum memiliki tab')) {
    return 'missing_sheets';
  }
  if (e?.status === 404 || msg.includes('NOT_FOUND') || msg.includes('tidak ditemukan')) {
    return 'not_found';
  }
  return 'error';
}

async function withActiveBridge<T>(
  fn: (bridge: { spreadsheetId: string; workspaceToken: string }) => Promise<T>
): Promise<{ found: true; result: T } | { found: false }> {
  const candidates: Array<() => Promise<{ spreadsheetId: string; workspaceToken: string }>> = [];
  if (isServiceAccountMode()) {
    const defaultSheetId = getDefaultSpreadsheetId()!;
    candidates.push(async () => ({
      spreadsheetId: defaultSheetId,
      workspaceToken: await getServiceAccountAccessToken(false),
    }));
    candidates.push(async () => ({
      spreadsheetId: defaultSheetId,
      workspaceToken: await getServiceAccountAccessToken(true),
    }));
  }
  if (publicBridge) {
    const saved = publicBridge;
    candidates.push(async () => ({
      spreadsheetId: saved.spreadsheetId,
      workspaceToken: saved.workspaceToken,
    }));
  }
  if (candidates.length === 0) {
    return { found: false };
  }
  let lastErr: unknown = null;
  for (const getCandidate of candidates) {
    try {
      const bridge = await getCandidate();
      const result = await fn(bridge);
      return { found: true, result };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function nowWib(): string {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return `${formatter.format(new Date())} WIB`;
}

function todayWibDate(): string {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.createHash('sha256').update(`${salt}:${plain}`).digest('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(plain: string, stored: string): boolean {
  const parts = String(stored || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.createHash('sha256').update(`${salt}:${plain}`).digest();
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function normalizeDigits(val: unknown): string {
  return String(val ?? '').replace(/\D+/g, '');
}

function computeStatusLengkap(
  nikRaw: string,
  namaRaw: string
): 'Lengkap' | 'Sebagian' | 'Belum Lengkap' {
  const nik = normalizeDigits(nikRaw);
  const nama = String(namaRaw || '').trim();
  if (/^\d{16}$/.test(nik) && nama.length >= 2) return 'Lengkap';
  if (nik.length > 0 || nama.length > 0) return 'Sebagian';
  return 'Belum Lengkap';
}

function safeSpreadsheetId(raw: unknown): string {
  const id = String(raw || '').trim();
  if (!/^[a-zA-Z0-9_-]{10,120}$/.test(id)) {
    throw new Error('ID Google Spreadsheet tidak valid.');
  }
  return id;
}

function safeDriveId(raw: unknown): string {
  const id = String(raw || '').trim();
  if (!/^[a-zA-Z0-9_-]{10,120}$/.test(id)) {
    throw new Error('ID file Google Drive tidak valid.');
  }
  return id;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function extractDriveFileId(fotoVal: string): string | null {
  const s = String(fotoVal || '').trim();
  if (!s) return null;
  if (s.startsWith('drive:')) {
    const id = s.slice(6).trim();
    return /^[a-zA-Z0-9_-]{10,120}$/.test(id) ? id : null;
  }
  const m1 = s.match(/\/d\/([a-zA-Z0-9_-]{10,120})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,120})/);
  if (m2) return m2[1];
  return null;
}

function colIndexToLetter(index: number): string {
  let num = index + 1;
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters;
}

async function googleFetch(
  url: string,
  token: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    const err: Error & { status?: number } = new Error(
      'Sesi Google Workspace berakhir. Silakan hubungkan ulang akun Google Anda.'
    );
    err.status = 401;
    throw err;
  }
  return res;
}

async function getSpreadsheetMeta(spreadsheetId: string, token: string) {
  const url = `${SHEETS_API}/${encodeURIComponent(
    spreadsheetId
  )}?fields=spreadsheetId,properties.title,spreadsheetUrl,sheets.properties`;
  const res = await googleFetch(url, token);
  if (!res.ok) {
    const txt = await res.text();
    const isPermDenied = res.status === 403 && txt.includes('PERMISSION_DENIED');
    const isApiDisabled = res.status === 403 && txt.includes('SERVICE_DISABLED');
    const message = isPermDenied
      ? 'Akses Google Spreadsheet ditolak (403): akun Google / Service Account ini belum diberi akses Editor pada spreadsheet tersebut. Buka spreadsheet → klik Share → tambahkan email Service Account (client_email) sebagai Editor.'
      : isApiDisabled
        ? 'Google Sheets API belum diaktifkan di Google Cloud Console untuk project ini. Aktifkan Google Sheets API lalu coba lagi.'
        : `Gagal mengakses spreadsheet (${res.status}): ${formatGoogleError(txt)}`;
    const err: Error & { status?: number } = new Error(message);
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as {
    spreadsheetId: string;
    properties: { title: string };
    spreadsheetUrl: string;
    sheets: Array<{ properties: { sheetId: number; title: string; index: number } }>;
  };
}

interface SheetTable {
  sheetName: string;
  headers: string[];
  rows: Array<{ rowNumber: number; data: Record<string, string> }>;
}

async function readSheetTable(
  spreadsheetId: string,
  sheetName: string,
  token: string
): Promise<SheetTable> {
  const range = encodeURIComponent(`'${sheetName}'!A1:AZ5000`);
  const res = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`,
    token
  );
  if (!res.ok) {
    const txt = await res.text();
    const isPermDenied = res.status === 403 && txt.includes('PERMISSION_DENIED');
    const isApiDisabled = res.status === 403 && txt.includes('SERVICE_DISABLED');
    const isMissingTab = txt.includes('Unable to parse range');
    const err: Error & { status?: number } = new Error(
      isPermDenied
        ? `Akses sheet ${sheetName} ditolak (403 PERMISSION_DENIED): pastikan email Service Account (client_email) sudah di-Share sebagai Editor pada Google Spreadsheet.`
        : isApiDisabled
          ? `Google Sheets API belum diaktifkan di Google Cloud Console (SERVICE_DISABLED).`
          : isMissingTab
            ? `Spreadsheet belum memiliki tab '${sheetName}'. Pastikan DEFAULT_SPREADSHEET_ID mengarah ke spreadsheet database yang benar.`
            : `Gagal membaca sheet ${sheetName}: ${formatGoogleError(txt)}`
    );
    err.status = res.status;
    throw err;
  }
  const json = (await res.json()) as { values?: Array<Array<string | number | boolean>> };
  const values = json.values || [];
  if (values.length === 0) {
    return { sheetName, headers: [], rows: [] };
  }
  const headers = values[0].map((h) => String(h ?? '').trim());
  const rows: Array<{ rowNumber: number; data: Record<string, string> }> = [];
  for (let i = 1; i < values.length; i++) {
    const rowArr = values[i] || [];
    const nonEmpty = rowArr.some((cell) => String(cell ?? '').trim() !== '');
    if (!nonEmpty) continue;
    const data: Record<string, string> = {};
    headers.forEach((h, colIdx) => {
      if (h) {
        data[h] = rowArr[colIdx] !== undefined ? String(rowArr[colIdx]) : '';
      }
    });
    rows.push({ rowNumber: i + 1, data });
  }
  return { sheetName, headers, rows };
}

async function appendSheetRows(
  spreadsheetId: string,
  sheetName: string,
  headers: string[],
  objects: Array<Record<string, string | number>>,
  token: string
) {
  if (objects.length === 0) return;
  const values = objects.map((obj) =>
    headers.map((h) => (obj[h] !== undefined && obj[h] !== null ? obj[h] : ''))
  );
  const range = encodeURIComponent(`'${sheetName}'!A1`);
  const res = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gagal menambah baris ke ${sheetName}: ${formatGoogleError(txt)}`);
  }
}

async function updateSheetRowsBatch(
  spreadsheetId: string,
  sheetName: string,
  headers: string[],
  updates: Array<{ rowNumber: number; data: Record<string, string | number> }>,
  token: string
) {
  if (updates.length === 0) return;
  const lastCol = colIndexToLetter(headers.length - 1);
  const dataPayload = updates.map((u) => ({
    range: `'${sheetName}'!A${u.rowNumber}:${lastCol}${u.rowNumber}`,
    values: [headers.map((h) => (u.data[h] !== undefined ? u.data[h] : ''))],
  }));
  const res = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: dataPayload,
      }),
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gagal memperbarui baris di ${sheetName}: ${formatGoogleError(txt)}`);
  }
}

async function deleteSheetRow(
  spreadsheetId: string,
  sheetName: string,
  rowNumber: number,
  token: string
) {
  const meta = await getSpreadsheetMeta(spreadsheetId, token);
  const sheet = meta.sheets.find((s) => s.properties.title === sheetName);
  if (!sheet) throw new Error(`Sheet ${sheetName} tidak ditemukan.`);
  const res = await googleFetch(
    `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId: sheet.properties.sheetId,
                dimension: 'ROWS',
                startIndex: rowNumber - 1,
                endIndex: rowNumber,
              },
            },
          },
        ],
      }),
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gagal menghapus baris di ${sheetName}: ${formatGoogleError(txt)}`);
  }
}

async function findOrCreateDriveFolder(
  name: string,
  parentId: string | null,
  token: string
): Promise<string> {
  const escapedName = escapeDriveQueryValue(name);
  const parentClause = parentId
    ? ` and '${escapeDriveQueryValue(parentId)}' in parents`
    : ` and 'root' in parents`;
  const q = `name='${escapedName}' and mimeType='application/vnd.google-apps.folder' and trashed=false${parentClause}`;
  const searchRes = await googleFetch(
    `${DRIVE_API}/files?q=${encodeURIComponent(
      q
    )}&fields=files(id,name)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token
  );
  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  }
  const createRes = await googleFetch(
    `${DRIVE_API}/files?fields=id,name&supportsAllDrives=true`,
    token,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    }
  );
  if (!createRes.ok) {
    const txt = await createRes.text();
    throw new Error(`Gagal membuat folder Google Drive '${name}': ${formatGoogleError(txt)}`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

async function uploadMultipartToDrive(
  fileName: string,
  mimeType: string,
  contentBuffer: Buffer,
  parentFolderId: string,
  token: string
): Promise<{ id: string; webViewLink: string }> {
  const boundary = `pkh_boundary_${crypto.randomBytes(8).toString('hex')}`;
  const metadata = JSON.stringify({
    name: fileName,
    parents: [parentFolderId],
  });
  const preamble = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    'utf-8'
  );
  const ending = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  const body = Buffer.concat([preamble, contentBuffer, ending]);

  const res = await googleFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,webViewLink,name&supportsAllDrives=true`,
    token,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes('storageQuotaExceeded')) {
      throw new Error(
        'Kuota penyimpanan Google Drive Service Account tidak tersedia untuk folder My Drive biasa. Gunakan Shared Drive (Google Workspace) atau atur GOOGLE_DRIVE_FOTO_FOLDER_ID ke folder di dalam Shared Drive.'
      );
    }
    throw new Error(`Gagal mengunggah file ke Google Drive: ${formatGoogleError(txt)}`);
  }
  const json = (await res.json()) as { id: string; webViewLink?: string };
  return {
    id: json.id,
    webViewLink: json.webViewLink || `https://drive.google.com/file/d/${json.id}/view`,
  };
}

async function ensureAllSheetsAndHeaders(spreadsheetId: string, token: string) {
  const meta = await getSpreadsheetMeta(spreadsheetId, token);
  const existingTitles = new Set(meta.sheets.map((s) => s.properties.title));
  const addRequests: Array<Record<string, unknown>> = [];

  for (const sheetName of REQUIRED_SHEETS) {
    if (!existingTitles.has(sheetName)) {
      addRequests.push({
        addSheet: {
          properties: {
            title: sheetName,
            gridProperties: { frozenRowCount: 1 },
          },
        },
      });
    }
  }

  if (addRequests.length > 0) {
    const res = await googleFetch(
      `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      token,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: addRequests }),
      }
    );
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gagal membuat tab sheet: ${formatGoogleError(txt)}`);
    }
  }

  const freshMeta = await getSpreadsheetMeta(spreadsheetId, token);
  const formatRequests: Array<Record<string, unknown>> = [];

  for (const sheetName of REQUIRED_SHEETS) {
    const table = await readSheetTable(spreadsheetId, sheetName, token);
    const expectedHeaders = SHEET_HEADERS[sheetName];
    if (table.headers.length === 0) {
      await googleFetch(
        `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
          `'${sheetName}'!A1:${colIndexToLetter(expectedHeaders.length - 1)}1`
        )}?valueInputOption=RAW`,
        token,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ values: [expectedHeaders] }),
        }
      );

      const sProp = freshMeta.sheets.find((s) => s.properties.title === sheetName)?.properties;
      if (sProp) {
        formatRequests.push({
          repeatCell: {
            range: {
              sheetId: sProp.sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: expectedHeaders.length,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.118, green: 0.227, blue: 0.541 },
                textFormat: {
                  foregroundColor: { red: 1, green: 1, blue: 1 },
                  bold: true,
                },
              },
            },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        });
        formatRequests.push({
          updateSheetProperties: {
            properties: {
              sheetId: sProp.sheetId,
              gridProperties: { frozenRowCount: 1 },
            },
            fields: 'gridProperties.frozenRowCount',
          },
        });
      }
    }
  }

  if (formatRequests.length > 0) {
    await googleFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: formatRequests }),
    });
  }

  // Ensure initial default Tahap T4-2026 if empty
  const tahapTable = await readSheetTable(spreadsheetId, 'Tahap', token);
  if (tahapTable.rows.length === 0) {
    await appendSheetRows(
      spreadsheetId,
      'Tahap',
      SHEET_HEADERS.Tahap,
      [
        {
          ID: makeId('THP'),
          Dibuat: nowWib(),
          KodeTahap: 'T4-2026',
          NamaTahap: 'Tahap 4 2026',
          Tahun: 2026,
          NomorTahap: 4,
          Bulan1: 'Okt',
          Bulan2: 'Nov',
          Bulan3: 'Des',
          PeriodeLabel: 'OKTOBER – DESEMBER 2026',
          TanggalTtdDefault: 'Baki, Desember 2026',
          StatusAktif: 'Aktif',
          StatusBuka: 'Terbuka',
        },
      ],
      token
    );
  }

  // Ensure initial 6 Pendamping rows if empty
  const pendTable = await readSheetTable(spreadsheetId, 'Pendamping', token);
  if (pendTable.rows.length === 0) {
    const timestamp = nowWib();
    await appendSheetRows(
      spreadsheetId,
      'Pendamping',
      SHEET_HEADERS.Pendamping,
      DEFAULT_PENDAMPING.map((nama) => ({
        ID: makeId('PND'),
        Dibuat: timestamp,
        NamaPendamping: nama,
        Status: 'Aktif',
      })),
      token
    );
  }
}

function rowToTahap(data: Record<string, string>) {
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    KodeTahap: data.KodeTahap || '',
    NamaTahap: data.NamaTahap || '',
    Tahun: Number(data.Tahun || 2026),
    NomorTahap: (Number(data.NomorTahap || 1) as 1 | 2 | 3 | 4),
    Bulan1: data.Bulan1 || '',
    Bulan2: data.Bulan2 || '',
    Bulan3: data.Bulan3 || '',
    PeriodeLabel: data.PeriodeLabel || '',
    TanggalTtdDefault: data.TanggalTtdDefault || '',
    StatusAktif: (data.StatusAktif === 'Aktif' ? 'Aktif' : 'Arsip') as 'Aktif' | 'Arsip',
    StatusBuka: (data.StatusBuka === 'Terkunci' ? 'Terkunci' : 'Terbuka') as
      | 'Terbuka'
      | 'Terkunci',
  };
}

function rowToRekon(data: Record<string, string>) {
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    KodeTahap: data.KodeTahap || '',
    NOKK: normalizeDigits(data.NOKK),
    NAMA_PENERIMA: data.NAMA_PENERIMA || '',
    NIK: normalizeDigits(data.NIK),
    PENYALURAN_OLEH: data.PENYALURAN_OLEH || '',
    BANSOS: data.BANSOS || '',
    PROP_NAME: data.PROP_NAME || '',
    KAB_NAME: data.KAB_NAME || '',
    KEC_NAME: data.KEC_NAME || '',
    KEL_NAME: data.KEL_NAME || '',
    ALAMAT: data.ALAMAT || '',
    RT: data.RT || '',
    RW: data.RW || '',
    status: data.status || '',
    kode_batch_penyaluran: data.kode_batch_penyaluran || '',
    AK: Number(data.AK || 0),
    KOMPONEN: Number(data.KOMPONEN || 0),
    AUD: Number(data.AUD || 0),
    SD: Number(data.SD || 0),
    SMP: Number(data.SMP || 0),
    SMA: Number(data.SMA || 0),
    DISABILITAS: Number(data.DISABILITAS || 0),
    LANSIA: Number(data.LANSIA || 0),
    HAMIL: Number(data.HAMIL || 0),
    HAM: Number(data.HAM || 0),
    NOMINAL: Number(data.NOMINAL || 0),
    Desa: data.Desa || data.KEL_NAME || '',
    Pendamping: data.Pendamping || '',
    DIPERBARUI: data.DIPERBARUI || '',
  };
}

function rowToAnggota(data: Record<string, string>) {
  const katRaw = String(data.Kategori || 'LANSIA').toUpperCase();
  const kategori = (
    ['HAMIL', 'AUD', 'LANSIA', 'DISABILITAS'].includes(katRaw) ? katRaw : 'LANSIA'
  ) as 'HAMIL' | 'AUD' | 'LANSIA' | 'DISABILITAS';
  const nik = normalizeDigits(data.NIK);
  const nama = String(data.NamaAnggota || '');
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    KodeTahap: data.KodeTahap || '',
    KpmID: data.KpmID || '',
    NOKK: normalizeDigits(data.NOKK),
    Desa: data.Desa || '',
    Pendamping: data.Pendamping || '',
    Kategori: kategori,
    NamaAnggota: nama,
    NIK: nik,
    StatusLengkap: computeStatusLengkap(nik, nama),
    Diperbarui: data.Diperbarui || '',
    DiperbaruiOleh: data.DiperbaruiOleh || '',
  };
}

function rowToFoto(data: Record<string, string>) {
  const statusRaw = data.StatusVerifikasi || 'Menunggu';
  const status = (
    ['Menunggu', 'Diterima', 'Ditolak'].includes(statusRaw) ? statusRaw : 'Menunggu'
  ) as 'Menunggu' | 'Diterima' | 'Ditolak';
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    KodeTahap: data.KodeTahap || '',
    Tanggal: data.Tanggal || '',
    BulanVerifikasi: data.BulanVerifikasi || '',
    KpmID: data.KpmID || '',
    Desa: data.Desa || '',
    NoKK: normalizeDigits(data.NoKK),
    NamaPengurus: data.NamaPengurus || '',
    NamaAnggota: data.NamaAnggota || '',
    Kategori: (data.Kategori || 'UMUM') as
      | 'HAMIL'
      | 'AUD'
      | 'LANSIA'
      | 'DISABILITAS'
      | 'UMUM',
    JenisKegiatan: (data.JenisKegiatan || 'Posyandu') as
      | 'Posyandu'
      | 'Pemeriksaan Faskes'
      | 'Kegiatan Positif'
      | 'Lainnya',
    Catatan: data.Catatan || '',
    Foto: data.Foto || '',
    StatusVerifikasi: status,
    DiverifikasiOleh: data.DiverifikasiOleh || '',
    CatatanPetugas: data.CatatanPetugas || '',
    TanggalVerifikasi: data.TanggalVerifikasi || '',
  };
}

function rowToLog(data: Record<string, string>) {
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    KodeTahap: data.KodeTahap || '',
    Waktu: data.Waktu || '',
    Desa: data.Desa || '',
    Pendamping: data.Pendamping || '',
    Faskes: data.Faskes || '',
    Kategori: data.Kategori || '',
    JumlahJiwa: Number(data.JumlahJiwa || 0),
    FileDriveUrl: data.FileDriveUrl || '',
    DibuatOleh: data.DibuatOleh || '',
  };
}

function rowToPenggunaPublic(data: Record<string, string>) {
  return {
    ID: data.ID || '',
    Dibuat: data.Dibuat || '',
    Username: data.Username || '',
    NamaLengkap: data.NamaLengkap || '',
    Role: (data.Role === 'Admin' ? 'Admin' : 'Pendamping') as 'Admin' | 'Pendamping',
    NamaPendamping: data.NamaPendamping || '',
    Status: (data.Status === 'Nonaktif' ? 'Nonaktif' : 'Aktif') as 'Aktif' | 'Nonaktif',
  };
}

function getWorkspaceToken(req: express.Request): string {
  const token = String(req.headers['x-workspace-token'] || '').trim();
  if (!token) {
    const err: Error & { status?: number } = new Error(
      'Token koneksi Google Workspace tidak ditemukan. Silakan masuk dengan Google terlebih dahulu.'
    );
    err.status = 401;
    throw err;
  }
  return token;
}

async function resolveWorkspaceToken(
  req: express.Request
): Promise<{ token: string; isBrowserToken: boolean }> {
  const headerToken = String(req.headers['x-workspace-token'] || '').trim();
  if (headerToken) {
    return { token: headerToken, isBrowserToken: true };
  }
  if (isServiceAccountMode()) {
    const token = await getServiceAccountAccessToken();
    return { token, isBrowserToken: false };
  }
  const err: Error & { status?: number } = new Error(
    'Token koneksi Google Workspace tidak ditemukan. Silakan masuk dengan Google terlebih dahulu.'
  );
  err.status = 401;
  throw err;
}

function cekSesi_(req: express.Request): SessionData {
  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const err: Error & { status?: number } = new Error(
      'Sesi login petugas diperlukan.'
    );
    err.status = 401;
    throw err;
  }
  const token = match[1].trim();
  const session = sessions.get(token);
  if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
    sessions.delete(token);
    const err: Error & { status?: number } = new Error(
      'Sesi login telah berakhir. Silakan login kembali.'
    );
    err.status = 401;
    throw err;
  }
  return session;
}

function requireAdmin(session: SessionData) {
  if (session.role !== 'Admin') {
    const err: Error & { status?: number } = new Error(
      'Akses ditolak. Fitur ini hanya untuk Admin.'
    );
    err.status = 403;
    throw err;
  }
}

function handleError(res: express.Response, error: unknown) {
  const err = error as Error & { status?: number };
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  res.status(status).json({ error: err.message || 'Terjadi kesalahan pada server.' });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // =========================================================================
  // PUBLIC ENDPOINTS (NO LOGIN — strict non-leakage of citizen PII/NIK/NoKK)
  // =========================================================================
  app.get('/api/public/status', async (_req, res) => {
    try {
      const outcome = await withActiveBridge(async ({ spreadsheetId, workspaceToken }) => {
        const [tahapTable, rekonTable] = await Promise.all([
          readSheetTable(spreadsheetId, 'Tahap', workspaceToken),
          readSheetTable(spreadsheetId, 'RekonKesehatan', workspaceToken),
        ]);
        const activeRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');
        const desaSet = new Set<string>(DEFAULT_DESA_LIST);
        rekonTable.rows.forEach((r) => {
          const d = String(r.data.Desa || r.data.KEL_NAME || '').trim();
          if (d) desaSet.add(d);
        });
        return {
          ready: true,
          activeTahap: activeRow
            ? {
                KodeTahap: activeRow.data.KodeTahap || '',
                NamaTahap: activeRow.data.NamaTahap || '',
                Bulan1: activeRow.data.Bulan1 || '',
                Bulan2: activeRow.data.Bulan2 || '',
                Bulan3: activeRow.data.Bulan3 || '',
                PeriodeLabel: activeRow.data.PeriodeLabel || '',
                StatusBuka: activeRow.data.StatusBuka === 'Terkunci' ? 'Terkunci' : 'Terbuka',
              }
            : null,
          desaList: Array.from(desaSet).sort((a, b) => a.localeCompare(b, 'id')),
        };
      });
      if (!outcome.found) {
        res.json({
          ready: false,
          diagnostic: 'not_connected',
          activeTahap: null,
          desaList: DEFAULT_DESA_LIST,
        });
        return;
      }
      res.json(outcome.result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown';
      const diagnostic = classifyBridgeError(err);
      console.warn(`[public/status] (${diagnostic}): ${msg.replace(/\s+/g, ' ').slice(0, 180)}`);
      res.json({
        ready: false,
        diagnostic,
        activeTahap: null,
        desaList: DEFAULT_DESA_LIST,
      });
    }
  });

  app.post('/api/public/lapor', async (req, res) => {
    try {
      const bridge = await (async () => {
        const outcome = await withActiveBridge(async (b) => {
          // Probe lightweight sheet read only if both SA and fallback exist
          if (isServiceAccountMode() && publicBridge) {
            await readSheetTable(b.spreadsheetId, 'Tahap', b.workspaceToken);
          }
          return b;
        });
        return outcome.found ? outcome.result : null;
      })();
      if (!bridge) {
        res.status(503).json({
          error:
            'Portal laporan belum terhubung dengan Google Sheets. Mohon hubungi Admin PKH untuk mengaktifkan sistem.',
        });
        return;
      }
      const { spreadsheetId, workspaceToken } = bridge;
      const {
        desa,
        noKK,
        bulanVerifikasi,
        kategori,
        jenisKegiatan,
        namaAnggota,
        catatan,
        fotoDataUrl,
      } = req.body || {};

      const cleanDesa = String(desa || '').trim();
      const cleanNoKK = normalizeDigits(noKK);
      const cleanBulan = String(bulanVerifikasi || '').trim();
      const cleanJenis = String(jenisKegiatan || '').trim();
      const cleanKategori = String(kategori || 'UMUM').trim().toUpperCase();
      const cleanNamaAnggota = String(namaAnggota || '').trim().slice(0, 120);
      const cleanCatatan = String(catatan || '').trim().slice(0, 500);

      if (!cleanDesa || !/^\d{16}$/.test(cleanNoKK)) {
        res.status(400).json({ error: 'Desa dan No. KK (16 digit angka) wajib diisi dengan benar.' });
        return;
      }
      if (!['Posyandu', 'Pemeriksaan Faskes', 'Kegiatan Positif', 'Lainnya'].includes(cleanJenis)) {
        res.status(400).json({ error: 'Jenis kegiatan tidak valid.' });
        return;
      }
      if (!['HAMIL', 'AUD', 'LANSIA', 'DISABILITAS', 'UMUM'].includes(cleanKategori)) {
        res.status(400).json({ error: 'Kategori komponen tidak valid.' });
        return;
      }
      const fotoMatch = String(fotoDataUrl || '').match(/^data:(image\/(jpeg|png|webp));base64,(.+)$/);
      if (!fotoMatch) {
        res.status(400).json({ error: 'Foto wajib diunggah (format JPG, PNG, atau WebP).' });
        return;
      }
      const mimeType = fotoMatch[1];
      const ext = fotoMatch[2] === 'png' ? 'png' : fotoMatch[2] === 'webp' ? 'webp' : 'jpg';
      const imgBuffer = Buffer.from(fotoMatch[3], 'base64');
      if (imgBuffer.length === 0 || imgBuffer.length > 500 * 1024) {
        res.status(400).json({ error: 'Ukuran foto maksimal 500 KB.' });
        return;
      }

      const [tahapTable, rekonTable, anggotaTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', workspaceToken),
        readSheetTable(spreadsheetId, 'RekonKesehatan', workspaceToken),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', workspaceToken),
      ]);
      const activeRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');
      if (!activeRow) {
        res.status(400).json({ error: 'Belum ada Tahap verifikasi aktif saat ini.' });
        return;
      }
      if (activeRow.data.StatusBuka !== 'Terbuka') {
        res.status(403).json({
          error: `Tahap ${activeRow.data.NamaTahap} sudah dikunci dan tidak menerima laporan foto baru.`,
        });
        return;
      }
      const allowedMonths = [
        activeRow.data.Bulan1,
        activeRow.data.Bulan2,
        activeRow.data.Bulan3,
      ].filter(Boolean);
      if (!allowedMonths.includes(cleanBulan)) {
        res.status(400).json({ error: 'Bulan verifikasi tidak sesuai dengan tahap aktif.' });
        return;
      }

      const kodeTahap = activeRow.data.KodeTahap;
      // Strict server-side No. KK + Desa check without leaking citizen info
      const kpmMatch = rekonTable.rows.find((r) => {
        const rDesa = String(r.data.Desa || r.data.KEL_NAME || '').trim().toLowerCase();
        const rKK = normalizeDigits(r.data.NOKK);
        const rTahap = String(r.data.KodeTahap || '').trim();
        const inActiveTahap = !rTahap || rTahap === kodeTahap;
        return inActiveTahap && rDesa === cleanDesa.toLowerCase() && rKK === cleanNoKK;
      });
      const fallbackAnggotaMatch = !kpmMatch
        ? anggotaTable.rows.find((a) => {
            const aDesa = String(a.data.Desa || '').trim().toLowerCase();
            const aKK = normalizeDigits(a.data.NOKK);
            const aTahap = String(a.data.KodeTahap || '').trim();
            return aTahap === kodeTahap && aDesa === cleanDesa.toLowerCase() && aKK === cleanNoKK;
          })
        : undefined;

      if (!kpmMatch && !fallbackAnggotaMatch) {
        res.status(400).json({
          error:
            'Kombinasi No. KK dan Desa tidak ditemukan pada daftar sasaran tahap aktif. Periksa kembali penulisan Anda.',
        });
        return;
      }

      const matchedKpmId = kpmMatch?.data.ID || fallbackAnggotaMatch?.data.KpmID || '';
      const matchedDesa =
        kpmMatch?.data.Desa ||
        kpmMatch?.data.KEL_NAME ||
        fallbackAnggotaMatch?.data.Desa ||
        cleanDesa;
      const matchedPengurus = kpmMatch?.data.NAMA_PENERIMA || '';

      // Sync selected member from AnggotaKesehatan if anggotaId provided
      const requestedAnggotaId = String(req.body?.anggotaId || '').trim();
      let finalKategori = cleanKategori;
      let finalNamaAnggota = cleanNamaAnggota;
      let verifiedAnggotaId = '';
      if (requestedAnggotaId && requestedAnggotaId !== 'UMUM') {
        const anggotaRow = anggotaTable.rows.find((a) => {
          const rowId = a.data.ID || `ROW_${a.rowNumber}`;
          if (rowId !== requestedAnggotaId) return false;
          if (String(a.data.KodeTahap || '').trim() !== kodeTahap) return false;
          const sameKpm = Boolean(matchedKpmId && a.data.KpmID === matchedKpmId);
          const sameKK =
            normalizeDigits(a.data.NOKK) === cleanNoKK &&
            String(a.data.Desa || '').trim().toLowerCase() === cleanDesa.toLowerCase();
          return sameKpm || sameKK;
        });
        if (anggotaRow) {
          verifiedAnggotaId = anggotaRow.data.ID || `ROW_${anggotaRow.rowNumber}`;
          const dbKat = String(anggotaRow.data.Kategori || '').trim().toUpperCase();
          if (['HAMIL', 'AUD', 'LANSIA', 'DISABILITAS'].includes(dbKat)) {
            finalKategori = dbKat;
          }
          const dbNama = String(anggotaRow.data.NamaAnggota || '').trim();
          if (dbNama) {
            finalNamaAnggota = dbNama.slice(0, 120);
          }
        }
      }

      const rootFotoFolder =
        getConfiguredDriveFolderId('GOOGLE_DRIVE_FOTO_FOLDER_ID') ||
        (await findOrCreateDriveFolder(FOTO_FOLDER_NAME, null, workspaceToken));
      const tahapFotoFolder = await findOrCreateDriveFolder(kodeTahap, rootFotoFolder, workspaceToken);
      const safeAnggotaPart =
        verifiedAnggotaId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'UMUM';
      const safeFileName = `${cleanNoKK}-${safeAnggotaPart}.${ext}`;
      const uploaded = await uploadMultipartToDrive(
        safeFileName,
        mimeType,
        imgBuffer,
        tahapFotoFolder,
        workspaceToken
      );

      const newId = makeId('FTO');
      const tanggal = todayWibDate();
      await appendSheetRows(
        spreadsheetId,
        'FotoKegiatan',
        SHEET_HEADERS.FotoKegiatan,
        [
          {
            ID: newId,
            Dibuat: nowWib(),
            KodeTahap: kodeTahap,
            Tanggal: tanggal,
            BulanVerifikasi: cleanBulan,
            KpmID: matchedKpmId,
            Desa: matchedDesa,
            NoKK: cleanNoKK,
            NamaPengurus: matchedPengurus,
            NamaAnggota: finalNamaAnggota,
            Kategori: finalKategori,
            JenisKegiatan: cleanJenis,
            Catatan: cleanCatatan,
            Foto: `drive:${uploaded.id}`,
            StatusVerifikasi: 'Menunggu',
            DiverifikasiOleh: '',
            CatatanPetugas: '',
            TanggalVerifikasi: '',
          },
        ],
        workspaceToken
      );

      res.json({
        ok: true,
        id: newId,
        kodeTahap,
        tanggal,
        bulanVerifikasi: cleanBulan,
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // In-memory rate limiter for public No. KK lookup (20 requests/min/IP)
  const cekKkRateMap = new Map<string, { count: number; resetAt: number }>();

  app.post('/api/public/cek-kk', async (req, res) => {
    try {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown')
        .split(',')[0]
        .trim();
      const now = Date.now();
      const bucket = cekKkRateMap.get(ip);
      if (!bucket || now > bucket.resetAt) {
        cekKkRateMap.set(ip, { count: 1, resetAt: now + 60_000 });
      } else {
        if (bucket.count >= 20) {
          res.status(429).json({
            error: 'Terlalu banyak percobaan cek No. KK. Mohon tunggu 1 menit lalu coba lagi.',
          });
          return;
        }
        bucket.count += 1;
      }

      const bridge = await (async () => {
        const outcome = await withActiveBridge(async (b) => {
          if (isServiceAccountMode() && publicBridge) {
            await readSheetTable(b.spreadsheetId, 'Tahap', b.workspaceToken);
          }
          return b;
        });
        return outcome.found ? outcome.result : null;
      })();
      if (!bridge) {
        res.status(503).json({
          error:
            'Portal laporan belum terhubung dengan Google Sheets. Mohon hubungi Admin PKH untuk mengaktifkan sistem.',
        });
        return;
      }

      const cleanDesa = String(req.body?.desa || '').trim();
      const cleanNoKK = normalizeDigits(req.body?.noKK);
      if (!cleanDesa || !/^\d{16}$/.test(cleanNoKK)) {
        res.status(400).json({
          error: 'Pilih Desa dan masukkan tepat 16 digit angka No. KK terlebih dahulu.',
        });
        return;
      }

      const { spreadsheetId, workspaceToken } = bridge;
      const [tahapTable, rekonTable, anggotaTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', workspaceToken),
        readSheetTable(spreadsheetId, 'RekonKesehatan', workspaceToken),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', workspaceToken),
      ]);

      const activeRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');
      if (!activeRow) {
        res.status(400).json({ error: 'Belum ada Tahap verifikasi aktif saat ini.' });
        return;
      }
      if (activeRow.data.StatusBuka !== 'Terbuka') {
        res.status(403).json({
          error: `Tahap ${activeRow.data.NamaTahap} sudah dikunci dan tidak menerima laporan foto baru.`,
        });
        return;
      }

      const kodeTahap = activeRow.data.KodeTahap;
      const kpmMatch = rekonTable.rows.find((r) => {
        const rDesa = String(r.data.Desa || r.data.KEL_NAME || '').trim().toLowerCase();
        const rKK = normalizeDigits(r.data.NOKK);
        const rTahap = String(r.data.KodeTahap || '').trim();
        const inActiveTahap = !rTahap || rTahap === kodeTahap;
        return inActiveTahap && rDesa === cleanDesa.toLowerCase() && rKK === cleanNoKK;
      });

      const matchingMembers = anggotaTable.rows.filter((a) => {
        if (String(a.data.KodeTahap || '').trim() !== kodeTahap) return false;
        const aDesa = String(a.data.Desa || '').trim().toLowerCase();
        const aKK = normalizeDigits(a.data.NOKK);
        const sameKpm = Boolean(kpmMatch?.data.ID && a.data.KpmID === kpmMatch.data.ID);
        const sameKK = aKK === cleanNoKK && aDesa === cleanDesa.toLowerCase();
        return sameKpm || sameKK;
      });

      if (!kpmMatch && matchingMembers.length === 0) {
        res.status(404).json({
          error:
            'Kombinasi No. KK dan Desa tidak ditemukan pada data sasaran tahap aktif. Periksa kembali penulisan Anda.',
        });
        return;
      }

      // Deduplicate by ID and NEVER expose NIK, alamat, RT/RW, or nominal
      const seen = new Set<string>();
      const members = matchingMembers
        .filter((a) => {
          const id = a.data.ID || `${a.rowNumber}`;
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        })
        .map((a) => {
          const katRaw = String(a.data.Kategori || 'LANSIA').toUpperCase();
          const kategori = ['HAMIL', 'AUD', 'LANSIA', 'DISABILITAS'].includes(katRaw)
            ? katRaw
            : 'LANSIA';
          return {
            id: a.data.ID || `ROW_${a.rowNumber}`,
            kategori,
            namaAnggota: String(a.data.NamaAnggota || '').trim(),
          };
        });

      res.json({
        ok: true,
        kodeTahap,
        desa: kpmMatch?.data.Desa || kpmMatch?.data.KEL_NAME || matchingMembers[0]?.data.Desa || cleanDesa,
        namaPengurus: String(kpmMatch?.data.NAMA_PENERIMA || '').trim(),
        members,
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // =========================================================================
  // GOOGLE WORKSPACE SPREADSHEET & DRIVE SETUP
  // =========================================================================
  app.get('/api/workspace/config', (_req, res) => {
    res.json({
      defaultSpreadsheetId: getDefaultSpreadsheetId(),
      serviceAccountMode: isServiceAccountMode(),
    });
  });

  app.get('/api/workspace/spreadsheets', async (req, res) => {
    try {
      const token = getWorkspaceToken(req);
      const q =
        "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false";
      const driveRes = await googleFetch(
        `${DRIVE_API}/files?q=${encodeURIComponent(
          q
        )}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=25`,
        token
      );
      if (!driveRes.ok) {
        const txt = await driveRes.text();
        throw new Error(`Gagal memuat daftar spreadsheet: ${formatGoogleError(txt)}`);
      }
      const data = (await driveRes.json()) as {
        files?: Array<{ id: string; name: string; modifiedTime?: string }>;
      };
      res.json({ files: data.files || [] });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.post('/api/workspace/init', async (req, res) => {
    try {
      const { token, isBrowserToken } = await resolveWorkspaceToken(req);
      let spreadsheetId: string;
      const existingIdRaw = req.body?.spreadsheetId;

      if (!isBrowserToken) {
        // Without a browser Google token, restrict sheet initialization to Admin PKH on DEFAULT_SPREADSHEET_ID
        const session = cekSesi_(req);
        requireAdmin(session);
        spreadsheetId = getDefaultSpreadsheetId()!;
      } else if (existingIdRaw) {
        spreadsheetId = safeSpreadsheetId(existingIdRaw);
      } else {
        // Check if app already created one with the exact name
        const q = `name='${escapeDriveQueryValue(
          SPREADSHEET_TITLE
        )}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`;
        const searchRes = await googleFetch(
          `${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`,
          token
        );
        const searchData = searchRes.ok
          ? ((await searchRes.json()) as { files?: Array<{ id: string }> })
          : { files: [] };

        if (searchData.files && searchData.files.length > 0 && !req.body?.forceNew) {
          spreadsheetId = searchData.files[0].id;
        } else {
          const createRes = await googleFetch(SHEETS_API, token, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              properties: {
                title: SPREADSHEET_TITLE,
                timeZone: 'Asia/Jakarta',
                locale: 'id_ID',
              },
              sheets: REQUIRED_SHEETS.map((title) => ({
                properties: {
                  title,
                  gridProperties: { frozenRowCount: 1 },
                },
              })),
            }),
          });
          if (!createRes.ok) {
            const txt = await createRes.text();
            throw new Error(`Gagal membuat Google Spreadsheet baru: ${formatGoogleError(txt)}`);
          }
          const created = (await createRes.json()) as { spreadsheetId: string };
          spreadsheetId = created.spreadsheetId;
        }
      }

      await ensureAllSheetsAndHeaders(spreadsheetId, token);
      const [arsipFolderId, fotoFolderId] = await Promise.all([
        getConfiguredDriveFolderId('GOOGLE_DRIVE_ARSIP_FOLDER_ID') ||
          findOrCreateDriveFolder(ARSIP_FOLDER_NAME, null, token),
        getConfiguredDriveFolderId('GOOGLE_DRIVE_FOTO_FOLDER_ID') ||
          findOrCreateDriveFolder(FOTO_FOLDER_NAME, null, token),
      ]);

      const meta = await getSpreadsheetMeta(spreadsheetId, token);
      const [penggunaTable, tahapTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Pengguna', token),
        readSheetTable(spreadsheetId, 'Tahap', token),
      ]);
      const hasAdmin = penggunaTable.rows.some(
        (r) => r.data.Role === 'Admin' && r.data.Status !== 'Nonaktif'
      );
      const activeTahapRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');

      if (isBrowserToken) {
        publicBridge = { spreadsheetId, workspaceToken: token, updatedAt: Date.now() };
      }

      res.json({
        spreadsheetId,
        spreadsheetName: meta.properties.title,
        spreadsheetUrl: meta.spreadsheetUrl,
        hasAllSheets: true,
        missingSheets: [],
        needsAdminSetup: !hasAdmin,
        tahapAktif: activeTahapRow ? rowToTahap(activeTahapRow.data) : null,
        driveFolders: { arsipFolderId, fotoFolderId },
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.post('/api/workspace/status', async (req, res) => {
    try {
      const { token, isBrowserToken } = await resolveWorkspaceToken(req);
      const spreadsheetId = isBrowserToken
        ? safeSpreadsheetId(req.body?.spreadsheetId)
        : getDefaultSpreadsheetId()!;
      const meta = await getSpreadsheetMeta(spreadsheetId, token);
      const existingTitles = new Set(meta.sheets.map((s) => s.properties.title));
      const missingSheets = REQUIRED_SHEETS.filter((s) => !existingTitles.has(s));

      let needsAdminSetup = true;
      let tahapAktif = null;
      if (missingSheets.length === 0) {
        const [penggunaTable, tahapTable] = await Promise.all([
          readSheetTable(spreadsheetId, 'Pengguna', token),
          readSheetTable(spreadsheetId, 'Tahap', token),
        ]);
        needsAdminSetup = !penggunaTable.rows.some(
          (r) => r.data.Role === 'Admin' && r.data.Status !== 'Nonaktif'
        );
        const activeRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');
        tahapAktif = activeRow ? rowToTahap(activeRow.data) : null;
        if (isBrowserToken) {
          publicBridge = { spreadsheetId, workspaceToken: token, updatedAt: Date.now() };
        }
      }

      res.json({
        spreadsheetId,
        spreadsheetName: meta.properties.title,
        spreadsheetUrl: meta.spreadsheetUrl,
        hasAllSheets: missingSheets.length === 0,
        missingSheets,
        needsAdminSetup,
        tahapAktif,
        driveFolders: {},
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // =========================================================================
  // AUTHENTICATION (Pengguna Sheet, SHA-256 + random salt, Bearer in memory)
  // =========================================================================
  app.post('/api/auth/setup-admin', async (req, res) => {
    try {
      const { token, isBrowserToken } = await resolveWorkspaceToken(req);
      const spreadsheetId = isBrowserToken
        ? safeSpreadsheetId(req.body?.spreadsheetId)
        : getDefaultSpreadsheetId()!;
      const username = String(req.body?.username || '').trim().toLowerCase();
      const namaLengkap = String(req.body?.namaLengkap || '').trim();
      const password = String(req.body?.password || '');

      if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
        res.status(400).json({
          error: 'Username harus 3–40 karakter (huruf kecil, angka, titik, strip, atau garis bawah).',
        });
        return;
      }
      if (namaLengkap.length < 2) {
        res.status(400).json({ error: 'Nama lengkap minimal 2 karakter.' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: 'Password minimal 6 karakter.' });
        return;
      }

      const penggunaTable = await readSheetTable(spreadsheetId, 'Pengguna', token);
      const hasAdmin = penggunaTable.rows.some(
        (r) => r.data.Role === 'Admin' && r.data.Status !== 'Nonaktif'
      );
      if (hasAdmin) {
        res.status(403).json({
          error: 'Akun Admin sudah dibuat sebelumnya. Silakan login menggunakan akun tersebut.',
        });
        return;
      }

      const userId = makeId('USR');
      await appendSheetRows(
        spreadsheetId,
        'Pengguna',
        SHEET_HEADERS.Pengguna,
        [
          {
            ID: userId,
            Dibuat: nowWib(),
            Username: username,
            Password: hashPassword(password),
            NamaLengkap: namaLengkap,
            Role: 'Admin',
            NamaPendamping: '',
            Status: 'Aktif',
          },
        ],
        token
      );

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const session: SessionData = {
        token: sessionToken,
        userId,
        username,
        namaLengkap,
        role: 'Admin',
        namaPendamping: '',
        spreadsheetId,
        createdAt: Date.now(),
      };
      sessions.set(sessionToken, session);
      if (isBrowserToken) {
        publicBridge = { spreadsheetId, workspaceToken: token, updatedAt: Date.now() };
      }

      res.json({
        sessionToken,
        user: {
          ID: userId,
          Username: username,
          NamaLengkap: namaLengkap,
          Role: 'Admin',
          NamaPendamping: '',
          Status: 'Aktif',
        },
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { token, isBrowserToken } = await resolveWorkspaceToken(req);
      const spreadsheetId = isBrowserToken
        ? safeSpreadsheetId(req.body?.spreadsheetId)
        : getDefaultSpreadsheetId()!;
      const username = String(req.body?.username || '').trim().toLowerCase();
      const password = String(req.body?.password || '');

      if (!username || !password) {
        res.status(400).json({ error: 'Username dan password wajib diisi.' });
        return;
      }

      const penggunaTable = await readSheetTable(spreadsheetId, 'Pengguna', token);
      const found = penggunaTable.rows.find(
        (r) => String(r.data.Username || '').trim().toLowerCase() === username
      );
      if (!found || found.data.Status === 'Nonaktif') {
        res.status(401).json({ error: 'Username atau password salah, atau akun nonaktif.' });
        return;
      }
      if (!verifyPassword(password, found.data.Password)) {
        res.status(401).json({ error: 'Username atau password salah.' });
        return;
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const role = found.data.Role === 'Admin' ? 'Admin' : 'Pendamping';
      const session: SessionData = {
        token: sessionToken,
        userId: found.data.ID,
        username: found.data.Username,
        namaLengkap: found.data.NamaLengkap,
        role,
        namaPendamping: found.data.NamaPendamping || '',
        spreadsheetId,
        createdAt: Date.now(),
      };
      sessions.set(sessionToken, session);
      if (isBrowserToken) {
        publicBridge = { spreadsheetId, workspaceToken: token, updatedAt: Date.now() };
      }

      res.json({
        sessionToken,
        user: rowToPenggunaPublic(found.data),
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const authHeader = String(req.headers.authorization || '');
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) {
      sessions.delete(match[1].trim());
    }
    res.json({ ok: true });
  });

  // =========================================================================
  // PROTECTED DATA BOOTSTRAP & OPERATIONS
  // =========================================================================
  app.get('/api/data/bootstrap', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token, isBrowserToken } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      if (isBrowserToken) {
        publicBridge = { spreadsheetId, workspaceToken: token, updatedAt: Date.now() };
      }

      const [
        tahapTable,
        pendampingTable,
        rekonTable,
        anggotaTable,
        fotoTable,
        logTable,
        penggunaTable,
      ] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', token),
        readSheetTable(spreadsheetId, 'Pendamping', token),
        readSheetTable(spreadsheetId, 'RekonKesehatan', token),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', token),
        readSheetTable(spreadsheetId, 'FotoKegiatan', token),
        readSheetTable(spreadsheetId, 'LogVerifikasi', token),
        session.role === 'Admin'
          ? readSheetTable(spreadsheetId, 'Pengguna', token)
          : Promise.resolve({ sheetName: 'Pengguna', headers: [], rows: [] }),
      ]);

      const tahapList = tahapTable.rows.map((r) => rowToTahap(r.data));
      const tahapAktif = tahapList.find((t) => t.StatusAktif === 'Aktif') || tahapList[0] || null;
      const requestedKode = String(req.query.kodeTahap || '').trim();
      const selectedKode = requestedKode || tahapAktif?.KodeTahap || '';

      const pendampingList = pendampingTable.rows.map((r) => ({
        ID: r.data.ID || '',
        Dibuat: r.data.Dibuat || '',
        NamaPendamping: r.data.NamaPendamping || '',
        Status: (r.data.Status === 'Nonaktif' ? 'Nonaktif' : 'Aktif') as 'Aktif' | 'Nonaktif',
      }));

      const allRekon = rekonTable.rows.map((r) => rowToRekon(r.data));
      const rekonList = allRekon.filter((r) => {
        if (!selectedKode) return true;
        if (r.KodeTahap === selectedKode) return true;
        // Rows pasted manually without KodeTahap belong to active tahap
        return !r.KodeTahap && selectedKode === tahapAktif?.KodeTahap;
      });

      const anggotaList = anggotaTable.rows
        .map((r) => rowToAnggota(r.data))
        .filter((a) => !selectedKode || a.KodeTahap === selectedKode);

      const fotoList = fotoTable.rows
        .map((r) => rowToFoto(r.data))
        .filter((f) => !selectedKode || f.KodeTahap === selectedKode)
        .sort((a, b) => (b.Dibuat || '').localeCompare(a.Dibuat || ''));

      const logList = logTable.rows
        .map((r) => rowToLog(r.data))
        .filter((l) => !selectedKode || l.KodeTahap === selectedKode)
        .sort((a, b) => (b.Waktu || b.Dibuat || '').localeCompare(a.Waktu || a.Dibuat || ''));

      const penggunaList =
        session.role === 'Admin'
          ? penggunaTable.rows.map((r) => rowToPenggunaPublic(r.data))
          : [];

      res.json({
        selectedKode,
        tahapAktif,
        tahapList,
        pendampingList,
        rekonList,
        anggotaList,
        fotoList,
        logList,
        penggunaList,
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Import pasted Excel / CSV rows into RekonKesehatan
  app.post('/api/rekon/import', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const { kodeTahap, rows } = req.body || {};

      if (!Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ error: 'Tidak ada baris data yang dikirim untuk diimpor.' });
        return;
      }

      const timestamp = nowWib();
      const targetTahap = String(kodeTahap || '').trim();
      const objects = rows.map((raw: Record<string, unknown>) => ({
        ID: makeId('KPM'),
        Dibuat: timestamp,
        KodeTahap: targetTahap,
        NOKK: normalizeDigits(raw.NOKK),
        NAMA_PENERIMA: String(raw.NAMA_PENERIMA || '').trim(),
        NIK: normalizeDigits(raw.NIK),
        PENYALURAN_OLEH: String(raw.PENYALURAN_OLEH || '').trim(),
        BANSOS: String(raw.BANSOS || 'PKH').trim(),
        PROP_NAME: String(raw.PROP_NAME || 'JAWA TENGAH').trim(),
        KAB_NAME: String(raw.KAB_NAME || 'SUKOHARJO').trim(),
        KEC_NAME: String(raw.KEC_NAME || 'BAKI').trim(),
        KEL_NAME: String(raw.KEL_NAME || raw.Desa || '').trim(),
        ALAMAT: String(raw.ALAMAT || '').trim(),
        RT: String(raw.RT || '').trim(),
        RW: String(raw.RW || '').trim(),
        status: String(raw.status || 'AKTIF').trim(),
        kode_batch_penyaluran: String(raw.kode_batch_penyaluran || '').trim(),
        AK: Number(raw.AK || 0),
        KOMPONEN: Number(raw.KOMPONEN || 0),
        AUD: Number(raw.AUD || 0),
        SD: Number(raw.SD || 0),
        SMP: Number(raw.SMP || 0),
        SMA: Number(raw.SMA || 0),
        DISABILITAS: Number(raw.DISABILITAS || 0),
        LANSIA: Number(raw.LANSIA || 0),
        HAMIL: Number(raw.HAMIL || 0),
        HAM: Number(raw.HAM || 0),
        NOMINAL: Number(raw.NOMINAL || 0),
        Desa: String(raw.Desa || raw.KEL_NAME || '').trim(),
        Pendamping: String(raw.Pendamping || '').trim(),
        DIPERBARUI: timestamp,
      }));

      await appendSheetRows(
        spreadsheetId,
        'RekonKesehatan',
        SHEET_HEADERS.RekonKesehatan,
        objects,
        token
      );
      res.json({ ok: true, importedCount: objects.length });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Claim / release Pendamping massal
  app.post('/api/rekon/claim', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const { kpmIds, kodeTahap, pendamping } = req.body || {};

      if (!Array.isArray(kpmIds) || kpmIds.length === 0) {
        res.status(400).json({ error: 'Pilih minimal 1 KPM terlebih dahulu.' });
        return;
      }

      const [tahapTable, rekonTable, anggotaTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', token),
        readSheetTable(spreadsheetId, 'RekonKesehatan', token),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', token),
      ]);
      const tahapRow = tahapTable.rows.find((r) => r.data.KodeTahap === String(kodeTahap || ''));
      if (tahapRow && tahapRow.data.StatusBuka === 'Terkunci' && session.role !== 'Admin') {
        res.status(403).json({ error: 'Tahap ini sedang terkunci dan tidak dapat diubah.' });
        return;
      }

      const targetPendamping = String(pendamping ?? '').trim();
      if (
        session.role === 'Pendamping' &&
        targetPendamping !== '' &&
        session.namaPendamping &&
        targetPendamping !== session.namaPendamping
      ) {
        res.status(403).json({
          error: 'Pendamping hanya dapat mengklaim KPM atas nama sendiri atau melepas klaim.',
        });
        return;
      }

      const idSet = new Set<string>(kpmIds.map(String));
      const ts = nowWib();
      const rekonUpdates: Array<{ rowNumber: number; data: Record<string, string | number> }> = [];
      for (const r of rekonTable.rows) {
        if (idSet.has(r.data.ID)) {
          rekonUpdates.push({
            rowNumber: r.rowNumber,
            data: { ...r.data, Pendamping: targetPendamping, DIPERBARUI: ts },
          });
        }
      }

      const anggotaUpdates: Array<{ rowNumber: number; data: Record<string, string | number> }> =
        [];
      for (const a of anggotaTable.rows) {
        if (idSet.has(a.data.KpmID) && a.data.KodeTahap === String(kodeTahap || '')) {
          anggotaUpdates.push({
            rowNumber: a.rowNumber,
            data: {
              ...a.data,
              Pendamping: targetPendamping,
              Diperbarui: ts,
              DiperbaruiOleh: session.namaLengkap,
            },
          });
        }
      }

      await Promise.all([
        updateSheetRowsBatch(
          spreadsheetId,
          'RekonKesehatan',
          SHEET_HEADERS.RekonKesehatan,
          rekonUpdates,
          token
        ),
        updateSheetRowsBatch(
          spreadsheetId,
          'AnggotaKesehatan',
          SHEET_HEADERS.AnggotaKesehatan,
          anggotaUpdates,
          token
        ),
      ]);

      res.json({
        ok: true,
        updatedRekon: rekonUpdates.length,
        updatedAnggota: anggotaUpdates.length,
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Sync RekonKesehatan -> AnggotaKesehatan per Tahap (with optional copy from previous stage)
  app.post('/api/anggota/sync', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const kodeTahap = String(req.body?.kodeTahap || '').trim();
      const copyFromTahap = String(req.body?.copyFromTahap || '').trim();

      const [tahapTable, rekonTable, anggotaTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', token),
        readSheetTable(spreadsheetId, 'RekonKesehatan', token),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', token),
      ]);

      const targetTahapRow = tahapTable.rows.find((r) => r.data.KodeTahap === kodeTahap);
      if (!targetTahapRow) {
        res.status(404).json({ error: `Tahap ${kodeTahap} tidak ditemukan.` });
        return;
      }
      if (targetTahapRow.data.StatusBuka === 'Terkunci' && session.role !== 'Admin') {
        res.status(403).json({ error: 'Tahap ini sedang terkunci.' });
        return;
      }

      const activeTahapRow = tahapTable.rows.find((r) => r.data.StatusAktif === 'Aktif');
      const isTargetActive = activeTahapRow?.data.KodeTahap === kodeTahap;
      const ts = nowWib();

      // Auto-assign blank KodeTahap rows in RekonKesehatan when syncing active stage
      const rekonAssignUpdates: Array<{
        rowNumber: number;
        data: Record<string, string | number>;
      }> = [];
      const eligibleRekon = rekonTable.rows.filter((r) => {
        const rk = String(r.data.KodeTahap || '').trim();
        if (rk === kodeTahap) return true;
        if (!rk && isTargetActive) {
          rekonAssignUpdates.push({
            rowNumber: r.rowNumber,
            data: { ...r.data, KodeTahap: kodeTahap, DIPERBARUI: ts },
          });
          return true;
        }
        return false;
      });

      // Build existing member count map per KpmID + Kategori for target stage
      const existingCount = new Map<string, number>();
      anggotaTable.rows
        .filter((a) => a.data.KodeTahap === kodeTahap)
        .forEach((a) => {
          const key = `${a.data.KpmID}|${String(a.data.Kategori || '').toUpperCase()}`;
          existingCount.set(key, (existingCount.get(key) || 0) + 1);
        });

      // Optional previous stage pool keyed by NOKK|Kategori
      const prevPool = new Map<string, Array<{ NamaAnggota: string; NIK: string }>>();
      if (copyFromTahap && copyFromTahap !== kodeTahap) {
        anggotaTable.rows
          .filter((a) => a.data.KodeTahap === copyFromTahap)
          .forEach((a) => {
            const kk = normalizeDigits(a.data.NOKK);
            const kat = String(a.data.Kategori || '').toUpperCase();
            if (!kk || !kat) return;
            const key = `${kk}|${kat}`;
            const list = prevPool.get(key) || [];
            list.push({
              NamaAnggota: a.data.NamaAnggota || '',
              NIK: normalizeDigits(a.data.NIK),
            });
            prevPool.set(key, list);
          });
      }

      const newAnggotaRows: Array<Record<string, string | number>> = [];
      let copiedFromPrev = 0;

      for (const r of eligibleRekon) {
        const kpmId = r.data.ID || makeId('KPM');
        const nokk = normalizeDigits(r.data.NOKK);
        const desa = r.data.Desa || r.data.KEL_NAME || '';
        const pendamping = r.data.Pendamping || '';

        // Legacy MEMBERS_JSON support if present on row
        let legacyMembers: Array<{ kategori?: string; nama?: string; nik?: string }> = [];
        if (r.data.MEMBERS_JSON) {
          try {
            const parsed = JSON.parse(r.data.MEMBERS_JSON);
            if (Array.isArray(parsed)) legacyMembers = parsed;
          } catch {
            legacyMembers = [];
          }
        }

        const counts: Array<['HAMIL' | 'AUD' | 'LANSIA' | 'DISABILITAS', number]> = [
          ['HAMIL', Math.max(0, Number(r.data.HAMIL || 0), Number(r.data.HAM || 0))],
          ['AUD', Math.max(0, Number(r.data.AUD || 0))],
          ['LANSIA', Math.max(0, Number(r.data.LANSIA || 0))],
          ['DISABILITAS', Math.max(0, Number(r.data.DISABILITAS || 0))],
        ];

        for (const [kat, expectedQty] of counts) {
          const key = `${kpmId}|${kat}`;
          const alreadyHave = existingCount.get(key) || 0;
          const missing = expectedQty - alreadyHave;
          if (missing <= 0) continue;

          const legacyForKat = legacyMembers.filter(
            (m) => String(m.kategori || '').toUpperCase() === kat
          );
          const prevQueue = prevPool.get(`${nokk}|${kat}`) || [];

          for (let i = 0; i < missing; i++) {
            const fromLegacy = legacyForKat[alreadyHave + i];
            const fromPrev = prevQueue[alreadyHave + i];
            let nama = '';
            let nik = '';
            if (fromLegacy && (fromLegacy.nama || fromLegacy.nik)) {
              nama = String(fromLegacy.nama || '').trim();
              nik = normalizeDigits(fromLegacy.nik);
            } else if (fromPrev && (fromPrev.NamaAnggota || fromPrev.NIK)) {
              nama = fromPrev.NamaAnggota;
              nik = fromPrev.NIK;
              copiedFromPrev++;
            }

            newAnggotaRows.push({
              ID: makeId('ANG'),
              Dibuat: ts,
              KodeTahap: kodeTahap,
              KpmID: kpmId,
              NOKK: nokk,
              Desa: desa,
              Pendamping: pendamping,
              Kategori: kat,
              NamaAnggota: nama,
              NIK: nik,
              StatusLengkap: computeStatusLengkap(nik, nama),
              Diperbarui: ts,
              DiperbaruiOleh: session.namaLengkap,
            });
          }
        }
      }

      if (rekonAssignUpdates.length > 0) {
        await updateSheetRowsBatch(
          spreadsheetId,
          'RekonKesehatan',
          SHEET_HEADERS.RekonKesehatan,
          rekonAssignUpdates,
          token
        );
      }
      if (newAnggotaRows.length > 0) {
        await appendSheetRows(
          spreadsheetId,
          'AnggotaKesehatan',
          SHEET_HEADERS.AnggotaKesehatan,
          newAnggotaRows,
          token
        );
      }

      res.json({
        ok: true,
        createdCount: newAnggotaRows.length,
        copiedFromPrev,
        assignedRekonCount: rekonAssignUpdates.length,
      });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Batch save AnggotaKesehatan edits
  app.put('/api/anggota/batch-save', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const items = req.body?.items;

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Tidak ada perubahan anggota untuk disimpan.' });
        return;
      }

      const [tahapTable, anggotaTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', token),
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', token),
      ]);
      const lockedTahap = new Set(
        tahapTable.rows.filter((r) => r.data.StatusBuka === 'Terkunci').map((r) => r.data.KodeTahap)
      );

      const editMap = new Map<string, { NamaAnggota: string; NIK: string }>();
      for (const item of items) {
        if (!item?.ID) continue;
        const cleanNik = normalizeDigits(item.NIK);
        if (cleanNik.length > 16) {
          res.status(400).json({ error: `NIK tidak boleh lebih dari 16 digit (${item.ID}).` });
          return;
        }
        editMap.set(String(item.ID), {
          NamaAnggota: String(item.NamaAnggota ?? '').trim(),
          NIK: cleanNik,
        });
      }

      const ts = nowWib();
      const updates: Array<{ rowNumber: number; data: Record<string, string | number> }> = [];
      for (const row of anggotaTable.rows) {
        const edit = editMap.get(row.data.ID);
        if (!edit) continue;
        if (lockedTahap.has(row.data.KodeTahap) && session.role !== 'Admin') {
          res.status(403).json({
            error: `Tahap ${row.data.KodeTahap} terkunci dan tidak dapat diubah oleh Pendamping.`,
          });
          return;
        }
        updates.push({
          rowNumber: row.rowNumber,
          data: {
            ...row.data,
            NamaAnggota: edit.NamaAnggota,
            NIK: edit.NIK,
            StatusLengkap: computeStatusLengkap(edit.NIK, edit.NamaAnggota),
            Diperbarui: ts,
            DiperbaruiOleh: session.namaLengkap,
          },
        });
      }

      await updateSheetRowsBatch(
        spreadsheetId,
        'AnggotaKesehatan',
        SHEET_HEADERS.AnggotaKesehatan,
        updates,
        token
      );
      res.json({ ok: true, updatedCount: updates.length });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.post('/api/anggota/add', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const { kpmId, kodeTahap, kategori, namaAnggota, nik } = req.body || {};

      const [tahapTable, rekonTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'Tahap', token),
        readSheetTable(spreadsheetId, 'RekonKesehatan', token),
      ]);
      const tahapRow = tahapTable.rows.find((r) => r.data.KodeTahap === String(kodeTahap || ''));
      if (!tahapRow) {
        res.status(404).json({ error: 'Tahap tidak ditemukan.' });
        return;
      }
      if (tahapRow.data.StatusBuka === 'Terkunci' && session.role !== 'Admin') {
        res.status(403).json({ error: 'Tahap ini sedang terkunci.' });
        return;
      }
      const kpmRow = rekonTable.rows.find((r) => r.data.ID === String(kpmId || ''));
      if (!kpmRow) {
        res.status(404).json({ error: 'Data KPM tidak ditemukan.' });
        return;
      }
      const cleanKat = String(kategori || '').toUpperCase();
      if (!['HAMIL', 'AUD', 'LANSIA', 'DISABILITAS'].includes(cleanKat)) {
        res.status(400).json({ error: 'Kategori kesehatan tidak valid.' });
        return;
      }
      const cleanNik = normalizeDigits(nik);
      if (cleanNik.length > 16) {
        res.status(400).json({ error: 'NIK maksimal 16 digit.' });
        return;
      }
      const cleanNama = String(namaAnggota || '').trim();
      const ts = nowWib();
      const newObj = {
        ID: makeId('ANG'),
        Dibuat: ts,
        KodeTahap: String(kodeTahap),
        KpmID: kpmRow.data.ID,
        NOKK: normalizeDigits(kpmRow.data.NOKK),
        Desa: kpmRow.data.Desa || kpmRow.data.KEL_NAME || '',
        Pendamping: kpmRow.data.Pendamping || '',
        Kategori: cleanKat,
        NamaAnggota: cleanNama,
        NIK: cleanNik,
        StatusLengkap: computeStatusLengkap(cleanNik, cleanNama),
        Diperbarui: ts,
        DiperbaruiOleh: session.namaLengkap,
      };
      await appendSheetRows(
        spreadsheetId,
        'AnggotaKesehatan',
        SHEET_HEADERS.AnggotaKesehatan,
        [newObj],
        token
      );
      res.json({ ok: true, anggota: rowToAnggota(newObj) });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.delete('/api/anggota/:id', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const id = String(req.params.id || '');

      const [anggotaTable, fotoTable] = await Promise.all([
        readSheetTable(spreadsheetId, 'AnggotaKesehatan', token),
        readSheetTable(spreadsheetId, 'FotoKegiatan', token),
      ]);
      const target = anggotaTable.rows.find((r) => r.data.ID === id);
      if (!target) {
        res.status(404).json({ error: 'Baris anggota tidak ditemukan.' });
        return;
      }
      const hasVerifiedPhoto = fotoTable.rows.some(
        (f) =>
          f.data.StatusVerifikasi === 'Diterima' &&
          f.data.KodeTahap === target.data.KodeTahap &&
          f.data.KpmID === target.data.KpmID &&
          String(f.data.Kategori || '').toUpperCase() ===
            String(target.data.Kategori || '').toUpperCase()
      );
      if (hasVerifiedPhoto) {
        res.status(409).json({
          error:
            'Tidak dapat menghapus anggota karena terdapat foto kegiatan terverifikasi (Diterima) yang terkait.',
        });
        return;
      }

      await deleteSheetRow(spreadsheetId, 'AnggotaKesehatan', target.rowNumber, token);
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Verify FotoKegiatan
  app.post('/api/foto/verify', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const { id, statusVerifikasi, catatanPetugas } = req.body || {};

      if (!['Diterima', 'Ditolak', 'Menunggu'].includes(statusVerifikasi)) {
        res.status(400).json({ error: 'Status verifikasi tidak valid.' });
        return;
      }
      const fotoTable = await readSheetTable(spreadsheetId, 'FotoKegiatan', token);
      const target = fotoTable.rows.find((r) => r.data.ID === String(id || ''));
      if (!target) {
        res.status(404).json({ error: 'Data foto tidak ditemukan.' });
        return;
      }

      const ts = nowWib();
      await updateSheetRowsBatch(
        spreadsheetId,
        'FotoKegiatan',
        SHEET_HEADERS.FotoKegiatan,
        [
          {
            rowNumber: target.rowNumber,
            data: {
              ...target.data,
              StatusVerifikasi: statusVerifikasi,
              CatatanPetugas: String(catatanPetugas ?? '').trim().slice(0, 500),
              DiverifikasiOleh: session.namaLengkap,
              TanggalVerifikasi: ts,
            },
          },
        ],
        token
      );
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.delete('/api/foto/:id', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const id = String(req.params.id || '');
      const fotoTable = await readSheetTable(spreadsheetId, 'FotoKegiatan', token);
      const target = fotoTable.rows.find((r) => r.data.ID === id);
      if (!target) {
        res.status(404).json({ error: 'Data foto tidak ditemukan.' });
        return;
      }
      await deleteSheetRow(spreadsheetId, 'FotoKegiatan', target.rowNumber, token);
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Safe authenticated proxy for private Google Drive photos (never exposes public links)
  app.get('/api/drive/image/:fileId', async (req, res) => {
    try {
      cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const fileId = safeDriveId(req.params.fileId);
      const driveRes = await googleFetch(
        `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        token
      );
      if (!driveRes.ok) {
        res.status(driveRes.status).end();
        return;
      }
      const contentType = driveRes.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) {
        res.status(415).end();
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      const arrayBuf = await driveRes.arrayBuffer();
      res.send(Buffer.from(arrayBuf));
    } catch (error) {
      handleError(res, error);
    }
  });

  // Archive printable form to Google Drive & log to LogVerifikasi
  app.post('/api/arsip/save', async (req, res) => {
    try {
      const session = cekSesi_(req);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const { kodeTahap, desa, pendamping, faskes, kategori, jumlahJiwa, htmlContent } =
        req.body || {};

      const cleanTahap = String(kodeTahap || '').trim();
      if (!cleanTahap || !htmlContent) {
        res.status(400).json({ error: 'Data arsip formulir tidak lengkap.' });
        return;
      }

      const rootFolder =
        getConfiguredDriveFolderId('GOOGLE_DRIVE_ARSIP_FOLDER_ID') ||
        (await findOrCreateDriveFolder(ARSIP_FOLDER_NAME, null, token));
      const tahapFolder = await findOrCreateDriveFolder(cleanTahap, rootFolder, token);
      const safeDesa = String(desa || 'SemuaDesa').replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeKat = String(kategori || 'Semua').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fileName = `Formulir_PKH_${cleanTahap}_${safeDesa}_${safeKat}_${todayWibDate()}.html`;

      const uploaded = await uploadMultipartToDrive(
        fileName,
        'text/html; charset=utf-8',
        Buffer.from(String(htmlContent), 'utf-8'),
        tahapFolder,
        token
      );

      const ts = nowWib();
      const logEntry = {
        ID: makeId('LOG'),
        Dibuat: ts,
        KodeTahap: cleanTahap,
        Waktu: ts,
        Desa: String(desa || 'Semua Desa'),
        Pendamping: String(pendamping || 'Semua Pendamping'),
        Faskes: String(faskes || '-'),
        Kategori: String(kategori || 'Semua Kategori'),
        JumlahJiwa: Number(jumlahJiwa || 0),
        FileDriveUrl: uploaded.webViewLink,
        DibuatOleh: session.namaLengkap,
      };
      await appendSheetRows(
        spreadsheetId,
        'LogVerifikasi',
        SHEET_HEADERS.LogVerifikasi,
        [logEntry],
        token
      );

      res.json({ ok: true, log: logEntry, fileUrl: uploaded.webViewLink });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Tahap management (Admin only)
  app.post('/api/tahap', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const b = req.body || {};

      const kodeTahap = String(b.KodeTahap || '').trim().toUpperCase();
      const namaTahap = String(b.NamaTahap || '').trim();
      const tahun = Number(b.Tahun || 2027);
      const nomorTahap = Number(b.NomorTahap || 1);
      if (!kodeTahap || !namaTahap || ![1, 2, 3, 4].includes(nomorTahap)) {
        res.status(400).json({ error: 'Kode tahap, nama tahap, dan nomor tahap (1–4) wajib diisi.' });
        return;
      }

      const tahapTable = await readSheetTable(spreadsheetId, 'Tahap', token);
      if (tahapTable.rows.some((r) => r.data.KodeTahap.toUpperCase() === kodeTahap)) {
        res.status(409).json({ error: `Kode tahap ${kodeTahap} sudah digunakan.` });
        return;
      }

      const newObj = {
        ID: makeId('THP'),
        Dibuat: nowWib(),
        KodeTahap: kodeTahap,
        NamaTahap: namaTahap,
        Tahun: tahun,
        NomorTahap: nomorTahap,
        Bulan1: String(b.Bulan1 || '').trim() || 'Jan',
        Bulan2: String(b.Bulan2 || '').trim() || 'Feb',
        Bulan3: String(b.Bulan3 || '').trim() || 'Mar',
        PeriodeLabel: String(b.PeriodeLabel || '').trim() || namaTahap.toUpperCase(),
        TanggalTtdDefault: String(b.TanggalTtdDefault || '').trim() || `Baki, ${tahun}`,
        StatusAktif: 'Arsip',
        StatusBuka: 'Terbuka',
      };
      await appendSheetRows(spreadsheetId, 'Tahap', SHEET_HEADERS.Tahap, [newObj], token);
      res.json({ ok: true, tahap: rowToTahap(newObj as unknown as Record<string, string>) });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.put('/api/tahap/:id', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const id = String(req.params.id || '');
      const b = req.body || {};

      const tahapTable = await readSheetTable(spreadsheetId, 'Tahap', token);
      const target = tahapTable.rows.find((r) => r.data.ID === id);
      if (!target) {
        res.status(404).json({ error: 'Tahap tidak ditemukan.' });
        return;
      }

      const updates: Array<{ rowNumber: number; data: Record<string, string | number> }> = [];
      const setActive = b.StatusAktif === 'Aktif';

      if (setActive) {
        for (const r of tahapTable.rows) {
          if (r.data.ID !== id && r.data.StatusAktif === 'Aktif') {
            updates.push({ rowNumber: r.rowNumber, data: { ...r.data, StatusAktif: 'Arsip' } });
          }
        }
      }

      updates.push({
        rowNumber: target.rowNumber,
        data: {
          ...target.data,
          NamaTahap: b.NamaTahap !== undefined ? String(b.NamaTahap).trim() : target.data.NamaTahap,
          Bulan1: b.Bulan1 !== undefined ? String(b.Bulan1).trim() : target.data.Bulan1,
          Bulan2: b.Bulan2 !== undefined ? String(b.Bulan2).trim() : target.data.Bulan2,
          Bulan3: b.Bulan3 !== undefined ? String(b.Bulan3).trim() : target.data.Bulan3,
          PeriodeLabel:
            b.PeriodeLabel !== undefined ? String(b.PeriodeLabel).trim() : target.data.PeriodeLabel,
          TanggalTtdDefault:
            b.TanggalTtdDefault !== undefined
              ? String(b.TanggalTtdDefault).trim()
              : target.data.TanggalTtdDefault,
          StatusAktif: setActive ? 'Aktif' : target.data.StatusAktif,
          StatusBuka:
            b.StatusBuka === 'Terkunci' || b.StatusBuka === 'Terbuka'
              ? b.StatusBuka
              : target.data.StatusBuka,
        },
      });

      await updateSheetRowsBatch(spreadsheetId, 'Tahap', SHEET_HEADERS.Tahap, updates, token);
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Pendamping master management (Admin only, deactivate instead of delete)
  app.post('/api/pendamping', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const nama = String(req.body?.NamaPendamping || '').trim();
      if (nama.length < 2) {
        res.status(400).json({ error: 'Nama pendamping minimal 2 karakter.' });
        return;
      }
      const table = await readSheetTable(spreadsheetId, 'Pendamping', token);
      if (table.rows.some((r) => r.data.NamaPendamping.toLowerCase() === nama.toLowerCase())) {
        res.status(409).json({ error: 'Nama pendamping sudah ada.' });
        return;
      }
      await appendSheetRows(
        spreadsheetId,
        'Pendamping',
        SHEET_HEADERS.Pendamping,
        [{ ID: makeId('PND'), Dibuat: nowWib(), NamaPendamping: nama, Status: 'Aktif' }],
        token
      );
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.put('/api/pendamping/:id', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const id = String(req.params.id || '');
      const table = await readSheetTable(spreadsheetId, 'Pendamping', token);
      const target = table.rows.find((r) => r.data.ID === id);
      if (!target) {
        res.status(404).json({ error: 'Pendamping tidak ditemukan.' });
        return;
      }
      await updateSheetRowsBatch(
        spreadsheetId,
        'Pendamping',
        SHEET_HEADERS.Pendamping,
        [
          {
            rowNumber: target.rowNumber,
            data: {
              ...target.data,
              NamaPendamping:
                req.body?.NamaPendamping !== undefined
                  ? String(req.body.NamaPendamping).trim()
                  : target.data.NamaPendamping,
              Status:
                req.body?.Status === 'Nonaktif' || req.body?.Status === 'Aktif'
                  ? req.body.Status
                  : target.data.Status,
            },
          },
        ],
        token
      );
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Pengguna management (Admin only, salted SHA-256 hash, deactivate instead of delete)
  app.post('/api/pengguna', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const b = req.body || {};
      const username = String(b.Username || '').trim().toLowerCase();
      const password = String(b.Password || '');
      const namaLengkap = String(b.NamaLengkap || '').trim();
      const role = b.Role === 'Admin' ? 'Admin' : 'Pendamping';
      const namaPendamping = String(b.NamaPendamping || '').trim();

      if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
        res.status(400).json({ error: 'Username harus 3–40 karakter huruf kecil/angka/._-' });
        return;
      }
      if (password.length < 6) {
        res.status(400).json({ error: 'Password minimal 6 karakter.' });
        return;
      }
      if (namaLengkap.length < 2) {
        res.status(400).json({ error: 'Nama lengkap minimal 2 karakter.' });
        return;
      }

      const table = await readSheetTable(spreadsheetId, 'Pengguna', token);
      if (table.rows.some((r) => r.data.Username.toLowerCase() === username)) {
        res.status(409).json({ error: 'Username sudah terdaftar.' });
        return;
      }

      await appendSheetRows(
        spreadsheetId,
        'Pengguna',
        SHEET_HEADERS.Pengguna,
        [
          {
            ID: makeId('USR'),
            Dibuat: nowWib(),
            Username: username,
            Password: hashPassword(password),
            NamaLengkap: namaLengkap,
            Role: role,
            NamaPendamping: namaPendamping,
            Status: 'Aktif',
          },
        ],
        token
      );
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  app.put('/api/pengguna/:id', async (req, res) => {
    try {
      const session = cekSesi_(req);
      requireAdmin(session);
      const { token } = await resolveWorkspaceToken(req);
      const spreadsheetId = session.spreadsheetId;
      const id = String(req.params.id || '');
      const b = req.body || {};

      const table = await readSheetTable(spreadsheetId, 'Pengguna', token);
      const target = table.rows.find((r) => r.data.ID === id);
      if (!target) {
        res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
        return;
      }

      let nextPassword = target.data.Password;
      if (b.newPassword !== undefined && String(b.newPassword).length > 0) {
        if (String(b.newPassword).length < 6) {
          res.status(400).json({ error: 'Password baru minimal 6 karakter.' });
          return;
        }
        nextPassword = hashPassword(String(b.newPassword));
      }

      await updateSheetRowsBatch(
        spreadsheetId,
        'Pengguna',
        SHEET_HEADERS.Pengguna,
        [
          {
            rowNumber: target.rowNumber,
            data: {
              ...target.data,
              NamaLengkap:
                b.NamaLengkap !== undefined
                  ? String(b.NamaLengkap).trim()
                  : target.data.NamaLengkap,
              Role:
                b.Role === 'Admin' || b.Role === 'Pendamping' ? b.Role : target.data.Role,
              NamaPendamping:
                b.NamaPendamping !== undefined
                  ? String(b.NamaPendamping).trim()
                  : target.data.NamaPendamping,
              Status:
                b.Status === 'Nonaktif' || b.Status === 'Aktif' ? b.Status : target.data.Status,
              Password: nextPassword,
            },
          },
        ],
        token
      );
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error);
    }
  });

  // Expose helper safely for frontend parsing
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, extractIdReady: typeof extractDriveFileId === 'function' });
  });

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server Verifikasi Kesehatan PKH berjalan di http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
