import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  Database,
  FolderOpen,
  Plus,
  RefreshCw,
  LogOut,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { GoogleSignInButton } from './GoogleSignInButton';
import { DatabaseLoadingOverlay } from './DatabaseLoadingOverlay';
import { apiRequest, ApiError } from '../lib/api';
import type {
  PenggunaPublic,
  WorkspaceSpreadsheetOption,
  WorkspaceStatusResponse,
  ConfirmDialogState,
} from '../types';

interface StaffAuthFlowProps {
  serviceAccountMode?: boolean;
  onServiceAccountDetected?: (enabled: boolean) => void;
  googleEmail: string | null;
  workspaceToken: string | null;
  isConnectingGoogle: boolean;
  authError: string | null;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onBackHome: () => void;
  onLoginSuccess: (
    spreadsheetId: string,
    workspaceStatus: WorkspaceStatusResponse,
    sessionToken: string,
    user: PenggunaPublic
  ) => void;
  onRequestConfirm: (state: Omit<ConfirmDialogState, 'open'>) => void;
  onUnauthorizedWorkspace: () => void;
}

export const StaffAuthFlow: React.FC<StaffAuthFlowProps> = ({
  serviceAccountMode = false,
  onServiceAccountDetected,
  googleEmail,
  workspaceToken,
  isConnectingGoogle,
  authError,
  onGoogleSignIn,
  onGoogleSignOut,
  onBackHome,
  onLoginSuccess,
  onRequestConfirm,
  onUnauthorizedWorkspace,
}) => {
  const [spreadsheets, setSpreadsheets] = useState<WorkspaceSpreadsheetOption[]>([]);
  const [isLoadingSheets, setIsLoadingSheets] = useState(false);
  const [selectedSpreadsheetId, setSelectedSpreadsheetId] = useState('');
  const [manualSpreadsheetId, setManualSpreadsheetId] = useState('');
  const [wsStatus, setWsStatus] = useState<WorkspaceStatusResponse | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [isAutoChecking, setIsAutoChecking] = useState(false);
  const [autoStep, setAutoStep] = useState(0);
  const [autoRetry, setAutoRetry] = useState(0);
  const [skipAutoConnect, setSkipAutoConnect] = useState(false);
  const [saActive, setSaActive] = useState(serviceAccountMode);
  const [saChecked, setSaChecked] = useState(false);
  const [saFailed, setSaFailed] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const hasWorkspace = Boolean(workspaceToken || (saActive && !saFailed));

  const LAST_SHEET_KEY = 'pkh_baki_last_spreadsheet_id';
  const isValidSheetId = (val: string | null | undefined): val is string =>
    Boolean(val && /^[a-zA-Z0-9_-]{10,120}$/.test(val.trim()));

  const saveLastSpreadsheetId = useCallback((id: string) => {
    try {
      if (isValidSheetId(id)) {
        window.localStorage.setItem(LAST_SHEET_KEY, id.trim());
      }
    } catch {
      // Ignore storage quota/privacy mode errors
    }
  }, []);

  const clearLastSpreadsheetId = useCallback(() => {
    try {
      window.localStorage.removeItem(LAST_SHEET_KEY);
    } catch {
      // Ignore
    }
  }, []);

  // Admin first-run setup form state
  const [setupUsername, setSetupUsername] = useState('admin');
  const [setupNama, setSetupNama] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupPasswordConfirm, setSetupPasswordConfirm] = useState('');

  // Login form state
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  const loadSpreadsheets = useCallback(async () => {
    if (!workspaceToken) return;
    setIsLoadingSheets(true);
    setLocalError(null);
    try {
      const res = await apiRequest<{ files: WorkspaceSpreadsheetOption[] }>(
        '/api/workspace/spreadsheets',
        { workspaceToken }
      );
      setSpreadsheets(res.files || []);
      const defaultFile = res.files?.find((f) =>
        f.name.toLowerCase().includes('verifikasi_pkh_baki')
      );
      if (defaultFile && !selectedSpreadsheetId) {
        setSelectedSpreadsheetId(defaultFile.id);
      } else if (res.files?.length > 0 && !selectedSpreadsheetId) {
        setSelectedSpreadsheetId(res.files[0].id);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorizedWorkspace();
        return;
      }
      setLocalError(err instanceof Error ? err.message : 'Gagal memuat daftar spreadsheet.');
    } finally {
      setIsLoadingSheets(false);
    }
  }, [workspaceToken, selectedSpreadsheetId, onUnauthorizedWorkspace]);

  const checkSpreadsheetStatus = useCallback(
    async (spreadsheetId: string, isAuto = false, useServerCreds = false) => {
      if (!useServerCreds && !workspaceToken) return;
      if (!spreadsheetId.trim()) return;
      if (isAuto) {
        setIsAutoChecking(true);
        setAutoStep(1);
        setAutoRetry(0);
      } else {
        setBusyAction('check');
      }
      setLocalError(null);
      setNotice(null);
      try {
        let status: WorkspaceStatusResponse | null = null;
        let lastErr: unknown = null;
        const maxAttempts = useServerCreds ? 3 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          try {
            if (attempt > 1) setAutoRetry(attempt);
            status = await apiRequest<WorkspaceStatusResponse>('/api/workspace/status', {
              method: 'POST',
              workspaceToken: useServerCreds ? undefined : workspaceToken || undefined,
              body: JSON.stringify({ spreadsheetId: spreadsheetId.trim() }),
            });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
              throw err;
            }
            if (attempt < maxAttempts) {
              await new Promise((r) => window.setTimeout(r, attempt * 900));
            }
          }
        }
        if (lastErr || !status) {
          throw lastErr || new Error('Gagal memeriksa spreadsheet.');
        }
        if (isAuto) {
          setAutoRetry(0);
          setAutoStep(3);
        }
        setWsStatus(status);
        setSelectedSpreadsheetId(status.spreadsheetId);
        saveLastSpreadsheetId(status.spreadsheetId);
        if (useServerCreds) {
          setSaFailed(false);
        }
      } catch (err) {
        if (!useServerCreds && err instanceof ApiError && err.status === 401) {
          onUnauthorizedWorkspace();
          return;
        }
        if (useServerCreds) {
          setSaFailed(true);
          setLocalError(
            err instanceof Error
              ? err.message
              : 'Service Account server gagal mengakses Google Spreadsheet. Pastikan email Service Account sudah di-Share sebagai Editor.'
          );
          return;
        }
        if (isAuto) {
          clearLastSpreadsheetId();
          setNotice(
            'Spreadsheet sebelumnya tidak dapat diakses dengan akun Google ini. Silakan pilih atau buat spreadsheet.'
          );
          void loadSpreadsheets();
        } else {
          setLocalError(err instanceof Error ? err.message : 'Gagal memeriksa spreadsheet.');
        }
      } finally {
        if (isAuto) {
          setIsAutoChecking(false);
          setAutoRetry(0);
        } else {
          setBusyAction(null);
        }
      }
    },
    [
      workspaceToken,
      saveLastSpreadsheetId,
      clearLastSpreadsheetId,
      onUnauthorizedWorkspace,
      loadSpreadsheets,
    ]
  );

  // Check if backend already has Google Service Account configured for 24/7 password-only login
  useEffect(() => {
    if (workspaceToken || wsStatus || saChecked) return;
    let cancelled = false;
    const probeServerConfig = async () => {
      setIsAutoChecking(true);
      try {
        const cfg = await apiRequest<{
          defaultSpreadsheetId: string | null;
          serviceAccountMode?: boolean;
        }>('/api/workspace/config');
        if (cancelled) return;
        if (cfg.serviceAccountMode && isValidSheetId(cfg.defaultSpreadsheetId)) {
          setSaActive(true);
          onServiceAccountDetected?.(true);
          setSaChecked(true);
          await checkSpreadsheetStatus(cfg.defaultSpreadsheetId.trim(), true, true);
          return;
        }
        setSaActive(false);
        onServiceAccountDetected?.(false);
      } catch {
        // Fallback silently to standard Google Sign-In
      } finally {
        if (!cancelled) {
          setSaChecked(true);
          setIsAutoChecking(false);
        }
      }
    };
    void probeServerConfig();
    return () => {
      cancelled = true;
    };
  }, [workspaceToken, wsStatus, saChecked, onServiceAccountDetected, checkSpreadsheetStatus]);

  useEffect(() => {
    if (!workspaceToken) {
      if (!saActive) {
        setWsStatus(null);
        setSpreadsheets([]);
        setSkipAutoConnect(false);
      }
      return;
    }
    if (wsStatus || skipAutoConnect) return;

    let cancelled = false;
    const autoConnect = async () => {
      let candidateId: string | null = null;
      try {
        const saved = window.localStorage.getItem(LAST_SHEET_KEY);
        if (isValidSheetId(saved)) candidateId = saved.trim();
      } catch {
        // Ignore storage error
      }

      if (!candidateId) {
        try {
          const cfg = await apiRequest<{ defaultSpreadsheetId: string | null }>(
            '/api/workspace/config'
          );
          if (isValidSheetId(cfg.defaultSpreadsheetId)) {
            candidateId = cfg.defaultSpreadsheetId.trim();
          }
        } catch {
          // Ignore config fetch error
        }
      }

      if (cancelled) return;
      if (candidateId) {
        await checkSpreadsheetStatus(candidateId, true);
      } else {
        void loadSpreadsheets();
      }
    };

    void autoConnect();
    return () => {
      cancelled = true;
    };
  }, [workspaceToken, saActive, wsStatus, skipAutoConnect, checkSpreadsheetStatus, loadSpreadsheets]);

  const handleInitSpreadsheet = (existingId?: string, forceNew?: boolean) => {
    if (!workspaceToken) return;
    onRequestConfirm({
      title: existingId
        ? 'Lengkapi struktur tab Google Spreadsheet?'
        : 'Buat database Google Spreadsheet & folder Drive?',
      description: existingId
        ? 'Sistem akan menambahkan tab sheet yang belum ada (Tahap, RekonKesehatan, AnggotaKesehatan, FotoKegiatan, LogVerifikasi, Pendamping, Pengguna) beserta folder Google Drive yang diperlukan.'
        : 'Sistem akan membuat 1 file Google Spreadsheet baru bernama "Database_Verifikasi_PKH_Baki" dengan 7 tab sheet, tahap awal T4-2026 (Aktif & Terbuka), 6 baris awal Pendamping, serta folder Drive Arsip_Formulir_Kesehatan_PKH dan Foto_Kegiatan_KPM.',
      details: [
        'Tab: Tahap, RekonKesehatan, AnggotaKesehatan, FotoKegiatan, LogVerifikasi, Pendamping, Pengguna',
        'Tahap awal: T4-2026 (Oktober – Desember 2026)',
        'Folder Drive: Arsip_Formulir_Kesehatan_PKH & Foto_Kegiatan_KPM',
      ],
      confirmLabel: existingId ? 'Lengkapi Sheet' : 'Buat Database',
      onConfirm: async () => {
        setBusyAction('init');
        setLocalError(null);
        setNotice(null);
        try {
          const status = await apiRequest<WorkspaceStatusResponse>('/api/workspace/init', {
            method: 'POST',
            workspaceToken,
            body: JSON.stringify({
              spreadsheetId: existingId || undefined,
              forceNew: Boolean(forceNew),
            }),
          });
          setWsStatus(status);
          setSelectedSpreadsheetId(status.spreadsheetId);
          saveLastSpreadsheetId(status.spreadsheetId);
          setNotice(
            `Database "${status.spreadsheetName}" dan folder Google Drive siap digunakan.`
          );
          void loadSpreadsheets();
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            onUnauthorizedWorkspace();
            return;
          }
          setLocalError(
            err instanceof Error ? err.message : 'Gagal menyiapkan Google Spreadsheet.'
          );
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleSetupAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasWorkspace || !wsStatus) return;
    if (setupPassword !== setupPasswordConfirm) {
      setLocalError('Konfirmasi password tidak cocok.');
      return;
    }
    setBusyAction('setup');
    setLocalError(null);
    try {
      const res = await apiRequest<{ sessionToken: string; user: PenggunaPublic }>(
        '/api/auth/setup-admin',
        {
          method: 'POST',
          workspaceToken: workspaceToken || undefined,
          body: JSON.stringify({
            spreadsheetId: wsStatus.spreadsheetId,
            username: setupUsername,
            namaLengkap: setupNama,
            password: setupPassword,
          }),
        }
      );
      onLoginSuccess(wsStatus.spreadsheetId, wsStatus, res.sessionToken, res.user);
    } catch (err) {
      if (workspaceToken && err instanceof ApiError && err.status === 401) {
        onUnauthorizedWorkspace();
        return;
      }
      setLocalError(err instanceof Error ? err.message : 'Gagal membuat akun Admin.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasWorkspace || !wsStatus) return;
    setBusyAction('login');
    setLocalError(null);
    try {
      const res = await apiRequest<{ sessionToken: string; user: PenggunaPublic }>(
        '/api/auth/login',
        {
          method: 'POST',
          workspaceToken: workspaceToken || undefined,
          body: JSON.stringify({
            spreadsheetId: wsStatus.spreadsheetId,
            username: loginUsername,
            password: loginPassword,
          }),
        }
      );
      onLoginSuccess(wsStatus.spreadsheetId, wsStatus, res.sessionToken, res.user);
    } catch (err) {
      if (workspaceToken && err instanceof ApiError && err.status === 401 && err.message.includes('Google')) {
        onUnauthorizedWorkspace();
        return;
      }
      setLocalError(err instanceof Error ? err.message : 'Username atau password salah.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-2 sm:gap-4 px-4 sm:px-6">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#1e3a8a] transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
            Kembali
          </button>
          <span className="text-base font-bold text-[#172554] whitespace-nowrap shrink-0">
            Login Petugas PKH
          </span>
          <div className="w-20 text-right">
            {googleEmail && (
              <button
                type="button"
                onClick={onGoogleSignOut}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-red-700 transition-colors whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" />
                Putuskan
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-2xl px-4 sm:px-6 py-6 sm:py-10">
        {(authError || localError) && (
          <div className="mb-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 break-words">
            {localError || authError}
          </div>
        )}
        {notice && (
          <div className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 break-words">
            {notice}
          </div>
        )}

        {/* Auto-connecting frosted overlay matching dashboard loader */}
        <DatabaseLoadingOverlay
          open={!wsStatus && isAutoChecking}
          title="Menghubungkan ke Database"
          activeStep={autoStep}
          retryAttempt={autoRetry}
          maxRetries={3}
          steps={[
            { label: 'Menghubungkan ke server Google' },
            { label: 'Memverifikasi database spreadsheet' },
            { label: 'Memeriksa tahap aktif & hak akses' },
            { label: 'Menyiapkan halaman login' },
          ]}
        />

        {/* Step 1: Connect Google Sheets & Drive (hidden while auto-checking or when Service Account is ready) */}
        {!workspaceToken && !isAutoChecking && (!saActive || saFailed) && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-blue-50 text-[#1e3a8a]">
              <Database className="h-5 w-5" />
            </div>
            <h1 className="mt-5 text-2xl font-bold text-[#172554]">
              Hubungkan Google Sheets &amp; Drive
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {saFailed
                ? 'Koneksi otomatis server belum berhasil mengakses spreadsheet. Anda tetap dapat masuk menggunakan akun Google manual di bawah ini.'
                : 'Aplikasi ini menyimpan seluruh tabel verifikasi di Google Spreadsheet milik Anda dan mengarsipkan formulir serta foto kegiatan KPM ke Google Drive. Masuk dengan akun Google untuk mengakses atau membuat database PKH Kecamatan Baki.'}
            </p>
            <div className="mt-4 pt-4 border-t border-slate-100 text-xs text-slate-500 space-y-1">
              <p>Akses yang digunakan:</p>
              <p>· Google Sheets — membaca dan memperbarui tabel verifikasi PKH.</p>
              <p>· Google Drive — membuat dan mengelola folder arsip formulir serta foto kegiatan KPM.</p>
            </div>
            <div className="mt-7">
              <GoogleSignInButton
                onClick={onGoogleSignIn}
                disabled={isConnectingGoogle}
                label={isConnectingGoogle ? 'Menghubungkan akun Google...' : 'Sign in with Google'}
              />
            </div>
          </div>
        )}

        {/* Step 2: Select or Initialize Google Spreadsheet */}
        {workspaceToken && !wsStatus && !isAutoChecking && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#059669] break-all">
                  Terhubung sebagai {googleEmail}
                </p>
                <h1 className="mt-1 text-xl sm:text-2xl font-bold text-[#172554]">
                  Pilih atau Buat Database Spreadsheet
                </h1>
              </div>
              <button
                type="button"
                onClick={() => void loadSpreadsheets()}
                disabled={isLoadingSheets}
                className="self-start inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoadingSheets ? 'animate-spin' : ''}`} />
                Muat Ulang
              </button>
            </div>

            <div className="mt-6">
              <button
                type="button"
                onClick={() => handleInitSpreadsheet(undefined, false)}
                disabled={busyAction !== null}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#059669] px-5 py-3 text-sm font-semibold text-white hover:bg-[#047857] disabled:bg-emerald-400 transition-colors"
              >
                <Plus className="h-4 w-4" />
                {busyAction === 'init'
                  ? 'Menyiapkan Spreadsheet & Folder...'
                  : 'Siapkan Otomatis Database_Verifikasi_PKH_Baki'}
              </button>
              <p className="mt-2 text-xs text-slate-500">
                Jika file belum ada, sistem membuat 1 spreadsheet baru dengan 7 tab sheet lengkap,
                tahap awal T4-2026, serta folder Google Drive untuk arsip &amp; foto kegiatan.
              </p>
            </div>

            {spreadsheets.length > 0 && (
              <div className="mt-7 pt-6 border-t border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">
                  Atau buka spreadsheet yang sudah tersedia
                </h2>
                <div className="mt-3 space-y-2 max-h-56 overflow-y-auto">
                  {spreadsheets.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => void checkSpreadsheetStatus(f.id)}
                      disabled={busyAction !== null}
                      className={`w-full flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition-colors ${
                        selectedSpreadsheetId === f.id
                          ? 'border-[#1d4ed8] bg-blue-50/40'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-3">
                        <FolderOpen className="h-4 w-4 shrink-0 text-[#1e3a8a]" />
                        <span className="truncate text-sm font-medium text-slate-900">
                          {f.name}
                        </span>
                      </div>
                      <span className="text-xs font-medium text-[#1d4ed8] whitespace-nowrap shrink-0">
                        Buka
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-6 pt-6 border-t border-slate-200">
              <label
                htmlFor="manual-sheet-id"
                className="block text-xs font-medium text-slate-600"
              >
                Atau masukkan ID Google Spreadsheet secara manual
              </label>
              <div className="mt-2 flex flex-col sm:flex-row gap-2">
                <input
                  id="manual-sheet-id"
                  type="text"
                  value={manualSpreadsheetId}
                  onChange={(e) => setManualSpreadsheetId(e.target.value)}
                  placeholder="Contoh: 1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
                <button
                  type="button"
                  onClick={() => void checkSpreadsheetStatus(manualSpreadsheetId)}
                  disabled={!manualSpreadsheetId.trim() || busyAction !== null}
                  className="min-h-[42px] rounded-lg bg-[#1e3a8a] px-4 py-2 text-sm font-semibold text-white hover:bg-[#172554] disabled:bg-slate-300 whitespace-nowrap shrink-0"
                >
                  Periksa
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Step 2b: Missing sheets repair */}
        {hasWorkspace && wsStatus && !wsStatus.hasAllSheets && (
          <div className="rounded-xl border border-amber-200 bg-white p-5 sm:p-8">
            <h1 className="text-xl font-bold text-[#172554]">
              Struktur Sheet Belum Lengkap
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              Spreadsheet <span className="font-semibold">{wsStatus.spreadsheetName}</span> belum
              memiliki semua tab yang dibutuhkan. Tab yang perlu ditambahkan:{' '}
              <span className="font-mono text-xs">{wsStatus.missingSheets.join(', ')}</span>.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              {workspaceToken ? (
                <button
                  type="button"
                  onClick={() => handleInitSpreadsheet(wsStatus.spreadsheetId, false)}
                  disabled={busyAction !== null}
                  className="rounded-lg bg-[#059669] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#047857]"
                >
                  Lengkapi Tab Otomatis
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onGoogleSignIn}
                  disabled={isConnectingGoogle}
                  className="rounded-lg bg-[#059669] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#047857]"
                >
                  Masuk Google untuk Lengkapi Tab
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSkipAutoConnect(true);
                  setWsStatus(null);
                  setSaFailed(true);
                }}
                className="rounded-lg border border-slate-300 px-5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Pilih Spreadsheet Lain
              </button>
            </div>
            {!workspaceToken && (
              <p className="mt-3 text-xs text-slate-500">
                Jika Anda sebenarnya sudah memiliki spreadsheet lain yang berisi data, perbarui
                variabel <strong>DEFAULT_SPREADSHEET_ID</strong> pada pengaturan server ke ID
                spreadsheet tersebut.
              </p>
            )}
          </div>
        )}

        {/* Step 3a: First-Run Admin Setup */}
        {hasWorkspace && wsStatus && wsStatus.hasAllSheets && wsStatus.needsAdminSetup && (
          <form
            onSubmit={handleSetupAdmin}
            className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#059669]">
                  <ShieldCheck className="h-4 w-4" />
                  Setup Pertama Kali
                </div>
                <h1 className="mt-1 text-xl sm:text-2xl font-bold text-[#172554]">
                  Buat Akun Admin Pertama
                </h1>
                <p className="mt-1 text-sm text-slate-600">
                  Spreadsheet <span className="font-medium">{wsStatus.spreadsheetName}</span> belum
                  memiliki akun Admin. Buat akun Admin utama untuk mengelola tahap, data, dan
                  pengguna lainnya.
                </p>
              </div>
              {workspaceToken && (
                <button
                  type="button"
                  onClick={() => {
                    setSkipAutoConnect(true);
                    setWsStatus(null);
                    void loadSpreadsheets();
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-[#1e3a8a] whitespace-nowrap shrink-0"
                >
                  Ganti Sheet
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Username Admin
                </label>
                <input
                  type="text"
                  required
                  value={setupUsername}
                  onChange={(e) => setSetupUsername(e.target.value.toLowerCase())}
                  placeholder="admin"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Nama Lengkap
                </label>
                <input
                  type="text"
                  required
                  value={setupNama}
                  onChange={(e) => setSetupNama(e.target.value)}
                  placeholder="Koordinator PKH Baki"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Password (min. 6 karakter)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Konfirmasi Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={setupPasswordConfirm}
                  onChange={(e) => setSetupPasswordConfirm(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                />
              </div>
            </div>

            <p className="text-xs text-slate-500">
              Password akan disimpan dalam bentuk hash SHA-256 + salt acak di tab{' '}
              <span className="font-mono">Pengguna</span>.
            </p>

            <button
              type="submit"
              disabled={busyAction === 'setup'}
              className="w-full rounded-lg bg-[#059669] px-5 py-3 text-sm font-semibold text-white hover:bg-[#047857] disabled:bg-emerald-400 transition-colors"
            >
              {busyAction === 'setup' ? 'Menyimpan akun Admin...' : 'Buat Akun Admin & Masuk'}
            </button>
          </form>
        )}

        {/* Step 3b: Standard Username + Password Login */}
        {hasWorkspace && wsStatus && wsStatus.hasAllSheets && !wsStatus.needsAdminSetup && (
          <form
            onSubmit={handleLogin}
            className="rounded-xl border border-slate-200 bg-white p-5 sm:p-8 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1d4ed8]">
                  <UserCheck className="h-4 w-4" />
                  {wsStatus.spreadsheetName}
                </div>
                <h1 className="mt-1 text-xl sm:text-2xl font-bold text-[#172554]">
                  Masuk Akun Petugas
                </h1>
                {wsStatus.tahapAktif && (
                  <p className="mt-1 text-xs text-slate-500">
                    Tahap aktif: {wsStatus.tahapAktif.NamaTahap} ({wsStatus.tahapAktif.PeriodeLabel})
                  </p>
                )}
                {saActive && !workspaceToken && (
                  <p className="mt-1 text-xs font-medium text-[#059669]">
                    Terhubung otomatis ke database server — cukup masukkan username &amp; password.
                  </p>
                )}
              </div>
              {workspaceToken && (
                <button
                  type="button"
                  onClick={() => {
                    setSkipAutoConnect(true);
                    setWsStatus(null);
                    void loadSpreadsheets();
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-[#1e3a8a] whitespace-nowrap shrink-0"
                >
                  Ganti Sheet
                </button>
              )}
            </div>

            <div>
              <label
                htmlFor="login-username"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Username
              </label>
              <input
                id="login-username"
                type="text"
                required
                autoComplete="username"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                placeholder="Masukkan username petugas"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="Masukkan password"
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
              />
            </div>

            <button
              type="submit"
              disabled={busyAction === 'login'}
              className="w-full rounded-lg bg-[#1e3a8a] px-5 py-3 text-sm font-semibold text-white hover:bg-[#172554] disabled:bg-slate-400 transition-colors"
            >
              {busyAction === 'login' ? 'Memverifikasi...' : 'Login'}
            </button>
          </form>
        )}
      </main>
    </div>
  );
};
