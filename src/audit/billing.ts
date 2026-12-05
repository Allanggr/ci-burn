// GitHub-hosted runner prices, USD per minute, from
// https://docs.github.com/en/billing/reference/actions-runner-pricing (read 2026-12-05).
// GitHub "rounds the minutes and partial minutes each job uses up to the nearest whole minute".

export type Runner = {
  /** The label the job ran on, as GitHub reports it. */
  label: string;
  /** USD per billed minute; 0 when unknown or self-hosted. */
  rate: number;
  /** True when the label matched a priced row; false means "unpriced". */
  known: boolean;
  family: "linux" | "linux-arm" | "windows" | "macos" | "self-hosted" | "unknown";
  cores: number;
};

export const STANDARD_LINUX_RATE = 0.006;

/** x64 Linux larger runners by core count. */
const LINUX_X64: Record<number, number> = { 1: 0.002, 2: 0.006, 4: 0.012, 8: 0.022, 16: 0.042, 32: 0.082, 64: 0.162, 96: 0.252 };
const LINUX_ARM: Record<number, number> = { 2: 0.005, 4: 0.008, 8: 0.014, 16: 0.026, 32: 0.05, 64: 0.098 };
const WINDOWS_X64: Record<number, number> = { 2: 0.01, 4: 0.022, 8: 0.042, 16: 0.082, 32: 0.162, 64: 0.322, 96: 0.552 };
const WINDOWS_ARM: Record<number, number> = { 2: 0.008, 4: 0.014, 8: 0.026, 16: 0.05, 32: 0.098, 64: 0.194 };

/** Core count written in a label: `ubuntu-24-8core`, `linux-16-cores`, `8-core`, `4vcpu`. */
function coresIn(label: string): number | null {
  const m = /(\d+)[-_ ]?(?:v?cpu|cores?)\b/i.exec(label);
  return m ? Number(m[1]) : null;
}

/**
 * Price a job by its runner labels. Custom labels of larger runners are priced by the core
 * count in their name when there is one (`ubuntu-24-8core` -> Linux 8-core); `overrides`
 * (label -> USD) wins over everything.
 */
export function priceRunner(labels: string[], overrides: Record<string, number> = {}): Runner {
  const label = labels.find((l) => l !== "self-hosted") ?? labels[0] ?? "";
  for (const l of labels) if (l in overrides) return { label: l, rate: overrides[l], known: true, family: familyOf(l), cores: coresIn(l) ?? 2 };
  if (labels.includes("self-hosted")) return { label, rate: 0, known: false, family: "self-hosted", cores: coresIn(label) ?? 0 };
  const lower = label.toLowerCase();
  const cores = coresIn(lower);
  const arm = /arm/.test(lower);
  if (/^ubuntu-slim$/.test(lower)) return { label, rate: LINUX_X64[1], known: true, family: "linux", cores: 1 };
  if (/^(ubuntu|linux)/.test(lower)) {
    const table = arm ? LINUX_ARM : LINUX_X64;
    const c = cores ?? 2;
    const rate = table[c];
    return { label, rate: rate ?? 0, known: rate !== undefined, family: arm ? "linux-arm" : "linux", cores: c };
  }
  if (/^windows/.test(lower)) {
    const table = arm ? WINDOWS_ARM : WINDOWS_X64;
    const c = cores ?? 2;
    const rate = table[c];
    return { label, rate: rate ?? 0, known: rate !== undefined, family: "windows", cores: c };
  }
  if (/^macos/.test(lower)) {
    if (/xlarge/.test(lower)) return { label, rate: 0.102, known: true, family: "macos", cores: 5 };
    if (/large/.test(lower)) return { label, rate: 0.077, known: true, family: "macos", cores: 12 };
    return { label, rate: 0.062, known: true, family: "macos", cores: 4 };
  }
  if (cores !== null) {
    // A custom label with a core count and no OS word: Linux x64 is the common case.
    const rate = LINUX_X64[cores];
    return { label, rate: rate ?? 0, known: rate !== undefined, family: "linux", cores };
  }
  return { label, rate: 0, known: false, family: "unknown", cores: 0 };
}

function familyOf(label: string): Runner["family"] {
  const l = label.toLowerCase();
  if (/^windows/.test(l)) return "windows";
  if (/^macos/.test(l)) return "macos";
  if (/arm/.test(l)) return "linux-arm";
  return "linux";
}

export type JobTiming = { started_at: string | null; completed_at: string | null; conclusion: string | null };

/** Seconds a job ran, from its own started_at to completed_at; 0 when it never started. */
export function jobSeconds(job: JobTiming): number {
  if (!job.started_at || !job.completed_at) return 0;
  const s = (new Date(job.completed_at).getTime() - new Date(job.started_at).getTime()) / 1000;
  return s > 0 ? s : 0;
}

/** Minutes GitHub bills for a job: each job rounded up to the next whole minute; a skipped job bills nothing. */
export function billedMinutes(job: JobTiming): number {
  if (job.conclusion === "skipped") return 0;
  const s = jobSeconds(job);
  return s > 0 ? Math.ceil(s / 60) : 0;
}

/** Minutes of the standard 2-core Linux runner that cost the same: how the report compares runner sizes. */
export function twoCoreEquivalent(minutes: number, runner: Runner): number {
  return runner.rate > 0 ? (minutes * runner.rate) / STANDARD_LINUX_RATE : minutes;
}
