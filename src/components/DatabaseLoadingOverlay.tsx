import React from 'react';
import { BarChart3, Check, RefreshCw } from 'lucide-react';

export interface DatabaseLoadingStep {
  label: string;
}

interface DatabaseLoadingOverlayProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  /** 0-based index of the currently running step (0..steps.length). When equal to steps.length, all steps are complete. */
  activeStep: number;
  steps?: DatabaseLoadingStep[];
  retryAttempt?: number;
  maxRetries?: number;
}

const DEFAULT_STEPS: DatabaseLoadingStep[] = [
  { label: 'Menghubungkan ke server Google' },
  { label: 'Mengambil data KPM' },
  { label: 'Menyaring data sesuai hak akses' },
  { label: 'Menyiapkan tampilan' },
];

export const DatabaseLoadingOverlay: React.FC<DatabaseLoadingOverlayProps> = ({
  open,
  title = 'Memuat Data Beranda',
  subtitle,
  activeStep,
  steps = DEFAULT_STEPS,
  retryAttempt = 0,
  maxRetries = 3,
}) => {
  if (!open) return null;

  const clampedStep = Math.max(0, Math.min(activeStep, steps.length));
  const progressPct =
    clampedStep >= steps.length
      ? 100
      : Math.round(((clampedStep + 0.55) / steps.length) * 100);

  const currentLabel =
    subtitle ||
    (clampedStep < steps.length
      ? `${steps[clampedStep].label}...`
      : 'Data siap ditampilkan');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      role="status"
      aria-live="polite"
      aria-label={title}
    >
      <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-slate-800/95 px-7 py-8 shadow-2xl text-white">
        {/* Animated Circular Ring + BarChart Icon */}
        <div className="relative mx-auto flex h-24 w-24 items-center justify-center">
          <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-indigo-400 border-l-indigo-500/80 animate-spin" />
          <div
            className="absolute inset-2.5 rounded-full border-[3px] border-transparent border-b-emerald-400 border-r-emerald-300/80 animate-spin"
            style={{ animationDirection: 'reverse', animationDuration: '1.6s' }}
          />
          <div className="relative flex h-12 w-12 items-center justify-center rounded-xl bg-white shadow-md">
            <BarChart3 className="h-7 w-7 text-[#1e3a8a]" />
          </div>
        </div>

        <h2 className="mt-5 text-center text-xl font-bold tracking-tight text-white">
          {title}
        </h2>
        <p className="mt-1 text-center text-sm font-medium text-indigo-300">
          {currentLabel}
        </p>

        {retryAttempt > 0 && (
          <p className="mt-2 text-center text-xs text-amber-300 tabular-nums">
            Mencoba menghubungkan ulang ({retryAttempt}/{maxRetries})...
          </p>
        )}

        {/* Gradient Progress Bar */}
        <div className="mt-5 h-2 w-full overflow-hidden rounded-full bg-slate-700">
          <div
            className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-sky-400 to-emerald-400 transition-all duration-300 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* 4-Step Live Checklist */}
        <ul className="mt-6 space-y-3">
          {steps.map((step, idx) => {
            const done = idx < clampedStep;
            const active = idx === clampedStep;
            return (
              <li
                key={step.label}
                className="flex items-center gap-3 text-sm leading-snug"
              >
                {done ? (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-emerald-500 text-white">
                    <Check className="h-3.5 w-3.5 stroke-[3]" />
                  </span>
                ) : active ? (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-indigo-500/25 text-indigo-200">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  </span>
                ) : (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-700/80 border border-slate-600/80" />
                )}
                <span
                  className={
                    done
                      ? 'font-medium text-emerald-400'
                      : active
                        ? 'font-bold text-white'
                        : 'text-slate-400'
                  }
                >
                  {step.label}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
