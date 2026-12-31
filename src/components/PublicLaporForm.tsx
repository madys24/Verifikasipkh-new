import React, { useState, useRef } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Upload,
  AlertCircle,
  RefreshCw,
  Image as ImageIcon,
  Search,
  Users,
  Plus,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { compressImageFile } from '../lib/exportUtils';
import {
  KATEGORI_COLOR,
  KATEGORI_LABEL,
  type PublicPortalStatus,
  type KategoriFoto,
  type KategoriKesehatan,
  type JenisKegiatan,
} from '../types';

interface VerifiedMember {
  id: string;
  kategori: KategoriKesehatan;
  namaAnggota: string;
}

interface VerifiedKKData {
  kodeTahap: string;
  desa: string;
  namaPengurus: string;
  members: VerifiedMember[];
}

interface ReceiptInfo {
  id: string;
  kodeTahap: string;
  tanggal: string;
  bulanVerifikasi: string;
}

interface MemberReportDraft {
  slotId: string;
  anggotaId?: string;
  kategori: KategoriFoto;
  namaAnggota: string;
  dbHasName: boolean;
  jenisKegiatan: JenisKegiatan;
  catatan: string;
  fotoDataUrl: string | null;
  fotoFileName: string;
  fotoSizeBytes: number;
  isCompressing: boolean;
  error: string | null;
  receipt: ReceiptInfo | null;
}

interface PublicLaporFormProps {
  portalStatus: PublicPortalStatus;
  serverError?: string | null;
  onRefreshStatus: () => void;
  onBackHome: () => void;
}

function makeDraftFromMember(member: VerifiedMember): MemberReportDraft {
  return {
    slotId: member.id,
    anggotaId: member.id,
    kategori: member.kategori,
    namaAnggota: member.namaAnggota || '',
    dbHasName: Boolean(member.namaAnggota && member.namaAnggota.trim()),
    jenisKegiatan: 'Posyandu',
    catatan: '',
    fotoDataUrl: null,
    fotoFileName: '',
    fotoSizeBytes: 0,
    isCompressing: false,
    error: null,
    receipt: null,
  };
}

function makeUmumDraft(): MemberReportDraft {
  return {
    slotId: 'UMUM',
    anggotaId: undefined,
    kategori: 'UMUM',
    namaAnggota: '',
    dbHasName: false,
    jenisKegiatan: 'Kegiatan Positif',
    catatan: '',
    fotoDataUrl: null,
    fotoFileName: '',
    fotoSizeBytes: 0,
    isCompressing: false,
    error: null,
    receipt: null,
  };
}

export const PublicLaporForm: React.FC<PublicLaporFormProps> = ({
  portalStatus,
  serverError,
  onRefreshStatus,
  onBackHome,
}) => {
  const activeTahap = portalStatus.activeTahap;
  const bulanOptions = activeTahap
    ? [activeTahap.Bulan1, activeTahap.Bulan2, activeTahap.Bulan3].filter(Boolean)
    : [];

  const [desa, setDesa] = useState(portalStatus.desaList[0] || '');
  const [noKK, setNoKK] = useState('');
  const [bulanVerifikasi, setBulanVerifikasi] = useState(bulanOptions[0] || '');

  // KK verification & synced per-member report drafts
  const [isCheckingKK, setIsCheckingKK] = useState(false);
  const [kkError, setKkError] = useState<string | null>(null);
  const [verifiedData, setVerifiedData] = useState<VerifiedKKData | null>(null);
  const [drafts, setDrafts] = useState<MemberReportDraft[]>([]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sendProgress, setSendProgress] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allSubmitted, setAllSubmitted] = useState(false);

  // Per-slot file input refs so each member has independent Camera & Gallery pickers
  const cameraInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const galleryInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const effectiveBulan = bulanVerifikasi || bulanOptions[0] || '';
  const effectiveDesa = desa || portalStatus.desaList[0] || '';

  const clearVerification = () => {
    setVerifiedData(null);
    setDrafts([]);
    setKkError(null);
    setError(null);
    setAllSubmitted(false);
    setSendProgress(null);
  };

  const updateDraft = (slotId: string, patch: Partial<MemberReportDraft>) => {
    setDrafts((prev) =>
      prev.map((d) => (d.slotId === slotId ? { ...d, ...patch } : d))
    );
  };

  const handleCheckKK = async () => {
    const cleanKK = noKK.replace(/\D+/g, '');
    setKkError(null);
    setError(null);
    setAllSubmitted(false);
    if (!effectiveDesa) {
      setKkError('Silakan pilih desa domisili terlebih dahulu.');
      return;
    }
    if (!/^\d{16}$/.test(cleanKK)) {
      setKkError('No. KK wajib tepat 16 digit angka.');
      return;
    }

    setIsCheckingKK(true);
    try {
      const res = await apiRequest<{ ok: boolean } & VerifiedKKData>(
        '/api/public/cek-kk',
        {
          method: 'POST',
          body: JSON.stringify({
            desa: effectiveDesa,
            noKK: cleanKK,
          }),
        }
      );
      const members = res.members || [];
      setVerifiedData({
        kodeTahap: res.kodeTahap,
        desa: res.desa,
        namaPengurus: res.namaPengurus,
        members,
      });
      if (members.length > 0) {
        setDrafts(members.map(makeDraftFromMember));
      } else {
        setDrafts([makeUmumDraft()]);
      }
    } catch (err) {
      setVerifiedData(null);
      setDrafts([]);
      setKkError(
        err instanceof Error
          ? err.message
          : 'Gagal memeriksa No. KK pada database.'
      );
    } finally {
      setIsCheckingKK(false);
    }
  };

  const handleAddUmumSlot = () => {
    setDrafts((prev) => {
      if (prev.some((d) => d.slotId === 'UMUM')) return prev;
      return [...prev, makeUmumDraft()];
    });
  };

  const handleRemoveUmumSlot = () => {
    setDrafts((prev) => prev.filter((d) => d.slotId !== 'UMUM'));
  };

  const handleFileChange = async (
    slotId: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    // Reset input value so picking the same image again still triggers onChange
    e.target.value = '';
    if (!file) return;
    setError(null);
    updateDraft(slotId, { isCompressing: true, error: null });
    try {
      const compressed = await compressImageFile(file);
      updateDraft(slotId, {
        fotoDataUrl: compressed.dataUrl,
        fotoSizeBytes: compressed.sizeBytes,
        fotoFileName: file.name,
        isCompressing: false,
        error: null,
      });
    } catch (err) {
      updateDraft(slotId, {
        isCompressing: false,
        error: err instanceof Error ? err.message : 'Gagal memproses foto.',
      });
    }
  };

  const handleClearPhoto = (slotId: string) => {
    updateDraft(slotId, {
      fotoDataUrl: null,
      fotoFileName: '',
      fotoSizeBytes: 0,
      error: null,
    });
    if (cameraInputRefs.current[slotId]) {
      cameraInputRefs.current[slotId]!.value = '';
    }
    if (galleryInputRefs.current[slotId]) {
      galleryInputRefs.current[slotId]!.value = '';
    }
  };

  const readyToSendDrafts = drafts.filter((d) => d.fotoDataUrl && !d.receipt);
  const sentDrafts = drafts.filter((d) => Boolean(d.receipt));
  const anyCompressing = drafts.some((d) => d.isCompressing);
  const hasUmumSlot = drafts.some((d) => d.slotId === 'UMUM');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanKK = noKK.replace(/\D+/g, '');
    if (!effectiveDesa) {
      setError('Silakan pilih desa domisili.');
      return;
    }
    if (!/^\d{16}$/.test(cleanKK)) {
      setError('No. KK wajib tepat 16 digit angka.');
      return;
    }
    if (!verifiedData) {
      setError('Silakan tekan tombol "Cek KK & Anggota" terlebih dahulu.');
      return;
    }
    if (readyToSendDrafts.length === 0) {
      setError(
        'Silakan lampirkan foto kegiatan untuk minimal 1 anggota (dari kamera atau galeri HP).'
      );
      return;
    }

    setIsSubmitting(true);
    let failedCount = 0;

    for (let i = 0; i < readyToSendDrafts.length; i += 1) {
      const draft = readyToSendDrafts[i];
      const displayLabel =
        draft.namaAnggota.trim() ||
        (draft.kategori === 'UMUM'
          ? 'Umum / Kegiatan KPM'
          : KATEGORI_LABEL[draft.kategori]);

      setSendProgress({
        current: i + 1,
        total: readyToSendDrafts.length,
        label: displayLabel,
      });
      updateDraft(draft.slotId, { error: null });

      try {
        const res = await apiRequest<{
          ok: boolean;
          id: string;
          kodeTahap: string;
          tanggal: string;
          bulanVerifikasi: string;
        }>('/api/public/lapor', {
          method: 'POST',
          body: JSON.stringify({
            desa: effectiveDesa,
            noKK: cleanKK,
            bulanVerifikasi: effectiveBulan,
            anggotaId: draft.anggotaId,
            kategori: draft.kategori,
            jenisKegiatan: draft.jenisKegiatan,
            namaAnggota: draft.namaAnggota,
            catatan: draft.catatan,
            fotoDataUrl: draft.fotoDataUrl,
          }),
        });
        updateDraft(draft.slotId, {
          receipt: {
            id: res.id,
            kodeTahap: res.kodeTahap,
            tanggal: res.tanggal,
            bulanVerifikasi: res.bulanVerifikasi,
          },
          error: null,
        });
      } catch (err) {
        failedCount += 1;
        updateDraft(draft.slotId, {
          error:
            err instanceof Error
              ? err.message
              : 'Gagal mengirim laporan foto ini.',
        });
      }
    }

    setSendProgress(null);
    setIsSubmitting(false);

    if (failedCount === 0) {
      setAllSubmitted(true);
    } else {
      setError(
        `${failedCount} foto gagal terkirim. Foto yang sudah bertanda "Terkirim" aman dan tidak akan dikirim ganda — silakan coba kirim ulang foto yang gagal.`
      );
    }
  };

  const handleReset = () => {
    setNoKK('');
    clearVerification();
    cameraInputRefs.current = {};
    galleryInputRefs.current = {};
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-xl items-center justify-between px-4">
          <button
            type="button"
            onClick={onBackHome}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#1e3a8a] min-h-[44px] pr-2 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
            Beranda
          </button>
          <span className="text-sm font-bold text-[#172554] truncate">
            Lapor Foto Kegiatan KPM
          </span>
          <button
            type="button"
            onClick={onRefreshStatus}
            aria-label="Muat ulang status tahap"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-xl px-4 py-6">
        {!portalStatus.ready ? (
          <div className="rounded-xl border border-amber-200 bg-white p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-amber-600" />
            <h1 className="mt-3 text-lg font-bold text-[#172554]">
              {serverError
                ? 'Server Aplikasi Tidak Terjangkau'
                : portalStatus.diagnostic === 'permission_denied'
                  ? 'Akses Spreadsheet Ditolak (403)'
                  : portalStatus.diagnostic === 'api_disabled'
                    ? 'Google Sheets API Belum Aktif'
                  : portalStatus.diagnostic === 'not_found'
                    ? 'Spreadsheet Tidak Ditemukan (404)'
                    : portalStatus.diagnostic === 'missing_sheets'
                      ? 'Tab Spreadsheet Belum Lengkap'
                      : portalStatus.diagnostic === 'error'
                        ? 'Gagal Terhubung ke Database'
                        : 'Portal Belum Diaktifkan'}
            </h1>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              {serverError
                ? serverError
                : portalStatus.diagnostic === 'permission_denied'
                  ? 'Service Account server sudah aktif, tetapi belum diberi akses Editor pada Google Spreadsheet database. Admin perlu membuka Spreadsheet tersebut → klik Share → tambahkan alamat client_email dari file JSON Service Account sebagai Editor.'
                  : portalStatus.diagnostic === 'api_disabled'
                    ? 'Google Sheets API belum diaktifkan di Google Cloud Console pada project Service Account. Aktifkan Google Sheets API dan Google Drive API lalu coba lagi.'
                    : portalStatus.diagnostic === 'not_found'
                      ? 'ID Google Spreadsheet pada pengaturan server (DEFAULT_SPREADSHEET_ID) tidak ditemukan. Pastikan ID spreadsheet sudah sesuai.'
                      : portalStatus.diagnostic === 'missing_sheets'
                        ? 'Server sudah berhasil mengakses Google Spreadsheet, tetapi 7 tab wajib (Tahap, RekonKesehatan, AnggotaKesehatan, FotoKegiatan, LogVerifikasi, Pendamping, Pengguna) belum ditemukan. Periksa apakah DEFAULT_SPREADSHEET_ID sudah mengarah ke spreadsheet database yang benar.'
                        : portalStatus.diagnostic === 'error'
                          ? 'Server gagal membaca Google Sheets saat ini. Periksa izin berbagi spreadsheet atau coba muat ulang beberapa saat lagi.'
                          : 'Saat ini Admin PKH belum menghubungkan database Google Sheets pada sesi server ini. Silakan coba beberapa saat lagi atau hubungi Pendamping Sosial PKH setempat.'}
            </p>
            <button
              type="button"
              onClick={onRefreshStatus}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#1e3a8a] px-5 py-2.5 text-sm font-semibold text-white"
            >
              <RefreshCw className="h-4 w-4" />
              Periksa Lagi
            </button>
          </div>
        ) : activeTahap && activeTahap.StatusBuka === 'Terkunci' ? (
          <div className="rounded-xl border border-amber-200 bg-white p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-amber-600" />
            <h1 className="mt-3 text-lg font-bold text-[#172554]">
              Penerimaan Foto Ditutup Sementara
            </h1>
            <p className="mt-2 text-sm text-slate-600">
              {activeTahap.NamaTahap} ({activeTahap.PeriodeLabel}) sedang dikunci oleh Admin PKH
              dan tidak menerima unggahan foto baru.
            </p>
          </div>
        ) : allSubmitted && sentDrafts.length > 0 ? (
          <div className="rounded-xl border border-emerald-200 bg-white p-6 sm:p-7 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-[#059669]" />
            <h1 className="mt-3 text-xl font-bold text-[#172554]">
              {sentDrafts.length} Laporan Foto Berhasil Terkirim
            </h1>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Terima kasih telah mengirimkan bukti kehadiran. Seluruh foto di bawah ini kini
              menunggu verifikasi dari Pendamping Sosial PKH Kecamatan Baki.
            </p>

            <div className="mt-5 space-y-2.5 text-left">
              {sentDrafts.map((d) => {
                const katColor =
                  d.kategori === 'UMUM' ? null : KATEGORI_COLOR[d.kategori];
                const label =
                  d.kategori === 'UMUM'
                    ? 'Umum / Kegiatan KPM'
                    : KATEGORI_LABEL[d.kategori];
                return (
                  <div
                    key={d.slotId}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-bold uppercase text-[11px] ${
                          katColor ? katColor.text : 'text-slate-600'
                        }`}
                      >
                        {label}
                      </span>
                      <span className="font-mono font-semibold text-[#059669]">
                        {d.receipt?.id}
                      </span>
                    </div>
                    {d.namaAnggota.trim() && (
                      <p className="text-sm font-semibold text-slate-900">
                        {d.namaAnggota}
                      </p>
                    )}
                    <div className="flex flex-wrap justify-between gap-2 text-slate-500">
                      <span>{d.jenisKegiatan}</span>
                      <span className="tabular-nums">
                        {d.receipt?.bulanVerifikasi} · {d.receipt?.tanggal}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-6 flex flex-col gap-2.5">
              {drafts.some((d) => !d.receipt) && (
                <button
                  type="button"
                  onClick={() => setAllSubmitted(false)}
                  className="w-full rounded-lg border border-[#1e3a8a] bg-blue-50 px-5 py-3 text-sm font-semibold text-[#1e3a8a] hover:bg-blue-100"
                >
                  Lanjut Kirim Anggota Lain di KK Ini
                </button>
              )}
              <button
                type="button"
                onClick={handleReset}
                className="w-full rounded-lg bg-[#059669] px-5 py-3 text-sm font-semibold text-white hover:bg-[#047857]"
              >
                Lapor No. KK Lainnya
              </button>
              <button
                type="button"
                onClick={onBackHome}
                className="w-full rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Kembali ke Beranda
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <p className="text-xs font-semibold text-[#1d4ed8]">
                {activeTahap?.NamaTahap} · {activeTahap?.PeriodeLabel}
              </p>
              <h1 className="mt-1 text-xl font-bold text-[#172554]">
                Kirim Bukti Kehadiran Kegiatan
              </h1>
              <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Verifikasi No. KK Anda untuk menampilkan seluruh anggota kesehatan sesuai
                database. Setiap anggota memiliki slot foto tersendiri.{' '}
                <strong>Jangan mengunggah foto KTP atau KK.</strong>
              </p>
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {error}
              </div>
            )}

            {/* Step 1: Bulan, Desa & Cek No. KK */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                  Bulan Verifikasi
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {bulanOptions.map((bln) => (
                    <button
                      key={bln}
                      type="button"
                      onClick={() => setBulanVerifikasi(bln)}
                      className={`min-h-[44px] rounded-lg border text-sm font-semibold transition-colors ${
                        effectiveBulan === bln
                          ? 'border-[#1e3a8a] bg-[#1e3a8a] text-white'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {bln}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="lapor-desa"
                  className="block text-sm font-semibold text-slate-800 mb-1.5"
                >
                  Desa / Kelurahan
                </label>
                <select
                  id="lapor-desa"
                  required
                  value={effectiveDesa}
                  onChange={(e) => {
                    setDesa(e.target.value);
                    clearVerification();
                  }}
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                >
                  {portalStatus.desaList.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="lapor-kk"
                  className="block text-sm font-semibold text-slate-800 mb-1.5"
                >
                  Nomor Kartu Keluarga (No. KK)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="lapor-kk"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={16}
                    value={noKK}
                    onChange={(e) => {
                      const next = e.target.value.replace(/\D+/g, '').slice(0, 16);
                      setNoKK(next);
                      clearVerification();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCheckKK();
                      }
                    }}
                    placeholder="16 digit angka No. KK"
                    className="flex-1 min-w-0 min-h-[44px] rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono tabular-nums focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCheckKK()}
                    disabled={isCheckingKK || noKK.length !== 16}
                    className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#1e3a8a] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#172554] disabled:bg-slate-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isCheckingKK ? (
                      <RefreshCw className="h-4 w-4 animate-spin" />
                    ) : (
                      <Search className="h-4 w-4" />
                    )}
                    {isCheckingKK ? 'Mengecek...' : 'Cek KK & Anggota'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Masukkan 16 digit No. KK lalu tekan <strong>Cek KK &amp; Anggota</strong>. Data
                  NIK tidak pernah ditampilkan.
                </p>
              </div>

              {kkError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                  {kkError}
                </div>
              )}

              {verifiedData && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950 space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold text-[#059669]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    Data KK Terverifikasi ({verifiedData.desa})
                  </div>
                  {verifiedData.namaPengurus && (
                    <p className="text-slate-700">
                      Pengurus: <strong className="uppercase">{verifiedData.namaPengurus}</strong>
                    </p>
                  )}
                  <p className="text-slate-600 tabular-nums">
                    Ditemukan <strong>{verifiedData.members.length}</strong> anggota sasaran
                    kesehatan pada tahap {verifiedData.kodeTahap}.
                  </p>
                </div>
              )}
            </div>

            {/* Step 2: Dedicated Card + Photo Slot for EACH Synced Member */}
            {verifiedData && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-[#1e3a8a]" />
                    <h2 className="text-sm font-bold text-[#172554]">
                      Daftar Anggota &amp; Upload Foto
                    </h2>
                  </div>
                  <span className="text-xs font-medium text-slate-500 tabular-nums">
                    {readyToSendDrafts.length + sentDrafts.length}/{drafts.length} siap/terkirim
                  </span>
                </div>

                {verifiedData.members.length === 0 && (
                  <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5">
                    Belum ada daftar anggota yang tersinkron di database untuk No. KK ini. Anda
                    tetap dapat melapor pada kartu Umum di bawah.
                  </p>
                )}

                {verifiedData.members.length > 0 && (
                  <p className="text-xs text-slate-600 px-1">
                    Lampirkan foto untuk anggota yang hadir — bisa sekaligus semua anggota dalam 1
                    KK, atau hanya anggota yang sudah berkegiatan hari ini.
                  </p>
                )}

                {drafts.map((draft, idx) => {
                  const isUmum = draft.kategori === 'UMUM';
                  const katColor =
                    draft.kategori === 'UMUM' ? null : KATEGORI_COLOR[draft.kategori];
                  const katLabel =
                    draft.kategori === 'UMUM'
                      ? 'Umum / Kegiatan KPM'
                      : KATEGORI_LABEL[draft.kategori];
                  const sent = Boolean(draft.receipt);

                  return (
                    <div
                      key={draft.slotId}
                      className={`rounded-xl border bg-white p-5 space-y-4 transition-colors ${
                        sent
                          ? 'border-emerald-300 bg-emerald-50/20'
                          : draft.error
                            ? 'border-red-300'
                            : draft.fotoDataUrl
                              ? 'border-blue-300'
                              : 'border-slate-200'
                      }`}
                    >
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-slate-400 tabular-nums">
                              #{idx + 1}
                            </span>
                            <span
                              className={`text-[11px] font-bold uppercase ${
                                katColor ? katColor.text : 'text-slate-600'
                              }`}
                            >
                              {katLabel}
                            </span>
                            {sent && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#059669]">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Terkirim ({draft.receipt?.id})
                              </span>
                            )}
                          </div>
                          <h3 className="mt-1 text-base font-bold text-slate-900 break-words">
                            {draft.dbHasName
                              ? draft.namaAnggota
                              : isUmum
                                ? 'Kegiatan Umum / Lainnya'
                                : '(Nama belum dilengkapi pendamping)'}
                          </h3>
                        </div>

                        {isUmum && verifiedData.members.length > 0 && !sent && (
                          <button
                            type="button"
                            onClick={handleRemoveUmumSlot}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-700 shrink-0"
                            aria-label="Hapus kartu umum"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Hapus
                          </button>
                        )}
                      </div>

                      {draft.error && (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                          {draft.error}
                        </div>
                      )}

                      {!sent && (
                        <>
                          {/* Optional manual name input if DB has no name yet */}
                          {(!draft.dbHasName || isUmum) && (
                            <div>
                              <label
                                htmlFor={`lapor-nama-${draft.slotId}`}
                                className="block text-xs font-semibold text-slate-700 mb-1"
                              >
                                Nama Anggota yang Hadir (opsional)
                              </label>
                              <input
                                id={`lapor-nama-${draft.slotId}`}
                                type="text"
                                value={draft.namaAnggota}
                                onChange={(e) =>
                                  updateDraft(draft.slotId, {
                                    namaAnggota: e.target.value,
                                  })
                                }
                                placeholder="Contoh: nama balita / lansia / ibu hamil"
                                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                              />
                            </div>
                          )}

                          {/* Jenis Kegiatan & Catatan */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label
                                htmlFor={`lapor-jenis-${draft.slotId}`}
                                className="block text-xs font-semibold text-slate-700 mb-1"
                              >
                                Jenis Kegiatan
                              </label>
                              <select
                                id={`lapor-jenis-${draft.slotId}`}
                                value={draft.jenisKegiatan}
                                onChange={(e) =>
                                  updateDraft(draft.slotId, {
                                    jenisKegiatan: e.target.value as JenisKegiatan,
                                  })
                                }
                                className="w-full min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                              >
                                <option value="Posyandu">Posyandu</option>
                                <option value="Pemeriksaan Faskes">
                                  Pemeriksaan Faskes
                                </option>
                                <option value="Kegiatan Positif">
                                  Kegiatan Positif
                                </option>
                                <option value="Lainnya">Lainnya</option>
                              </select>
                            </div>
                            <div>
                              <label
                                htmlFor={`lapor-catatan-${draft.slotId}`}
                                className="block text-xs font-semibold text-slate-700 mb-1"
                              >
                                Catatan Singkat (opsional)
                              </label>
                              <input
                                id={`lapor-catatan-${draft.slotId}`}
                                type="text"
                                maxLength={500}
                                value={draft.catatan}
                                onChange={(e) =>
                                  updateDraft(draft.slotId, {
                                    catatan: e.target.value,
                                  })
                                }
                                placeholder="Contoh: Penimbangan balita"
                                className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                              />
                            </div>
                          </div>

                          {/* Independent Camera & Gallery Inputs for THIS Member */}
                          <div className="pt-1 space-y-2.5">
                            <span className="block text-xs font-semibold text-slate-700">
                              Foto Kegiatan ({isUmum ? 'Umum' : `Anggota #${idx + 1}`})
                              <span className="ml-1 font-normal text-slate-400">
                                · maks. 500 KB
                              </span>
                            </span>

                            <input
                              ref={(el) => {
                                cameraInputRefs.current[draft.slotId] = el;
                              }}
                              type="file"
                              accept="image/*"
                              capture="environment"
                              onChange={(e) => void handleFileChange(draft.slotId, e)}
                              className="sr-only"
                              id={`lapor-camera-${draft.slotId}`}
                            />
                            <input
                              ref={(el) => {
                                galleryInputRefs.current[draft.slotId] = el;
                              }}
                              type="file"
                              accept="image/*"
                              onChange={(e) => void handleFileChange(draft.slotId, e)}
                              className="sr-only"
                              id={`lapor-gallery-${draft.slotId}`}
                            />

                            {draft.fotoDataUrl ? (
                              <div className="space-y-2">
                                <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                                  <img
                                    src={draft.fotoDataUrl}
                                    alt={`Pratinjau foto ${draft.namaAnggota || katLabel}`}
                                    className="w-full max-h-64 object-contain"
                                  />
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                                  <span className="truncate max-w-[60%]">
                                    {draft.fotoFileName}
                                    {draft.fotoSizeBytes > 0 && (
                                      <span className="ml-1.5 font-semibold text-[#059669] tabular-nums">
                                        ({Math.max(1, Math.round(draft.fotoSizeBytes / 1024))} KB)
                                      </span>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-3 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        cameraInputRefs.current[draft.slotId]?.click()
                                      }
                                      className="font-semibold text-[#1d4ed8] hover:underline"
                                    >
                                      Kamera
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        galleryInputRefs.current[draft.slotId]?.click()
                                      }
                                      className="font-semibold text-[#059669] hover:underline"
                                    >
                                      Galeri
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleClearPhoto(draft.slotId)}
                                      className="font-semibold text-red-600 hover:underline"
                                    >
                                      Hapus
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : draft.isCompressing ? (
                              <div className="w-full flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center">
                                <RefreshCw className="h-5 w-5 animate-spin text-[#1e3a8a]" />
                                <span className="text-xs font-semibold text-slate-800">
                                  Mengompres foto (maks. 500 KB)...
                                </span>
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 gap-2.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    cameraInputRefs.current[draft.slotId]?.click()
                                  }
                                  className="min-h-[78px] flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-blue-300 bg-blue-50/40 px-3 py-3 text-center hover:border-[#1d4ed8] hover:bg-blue-50 transition-colors"
                                >
                                  <Camera className="h-5 w-5 text-[#1e3a8a]" />
                                  <span className="text-xs font-semibold text-[#172554]">
                                    Ambil dari Kamera
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    galleryInputRefs.current[draft.slotId]?.click()
                                  }
                                  className="min-h-[78px] flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-emerald-300 bg-emerald-50/40 px-3 py-3 text-center hover:border-[#059669] hover:bg-emerald-50 transition-colors"
                                >
                                  <ImageIcon className="h-5 w-5 text-[#059669]" />
                                  <span className="text-xs font-semibold text-[#172554]">
                                    Pilih dari Galeri HP
                                  </span>
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}

                {!hasUmumSlot && (
                  <button
                    type="button"
                    onClick={handleAddUmumSlot}
                    className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 hover:border-[#1e3a8a] hover:text-[#1e3a8a] transition-colors"
                  >
                    <Plus className="h-4 w-4" />
                    Tambah Foto Umum / Kegiatan KPM (opsional)
                  </button>
                )}

                <button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    anyCompressing ||
                    readyToSendDrafts.length === 0
                  }
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-lg bg-[#059669] px-6 py-3 text-sm font-semibold text-white hover:bg-[#047857] disabled:bg-slate-300 transition-colors"
                >
                  {isSubmitting ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {isSubmitting && sendProgress
                    ? `Mengirim foto ${sendProgress.current}/${sendProgress.total} (${sendProgress.label})...`
                    : readyToSendDrafts.length > 0
                      ? `Kirim Laporan Foto (${readyToSendDrafts.length} Foto)`
                      : 'Lampirkan Minimal 1 Foto untuk Mengirim'}
                </button>
              </div>
            )}
          </form>
        )}
      </main>
    </div>
  );
};
