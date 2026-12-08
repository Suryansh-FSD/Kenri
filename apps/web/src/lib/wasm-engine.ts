import type { LiveProgram } from "./cloud-programs";

export interface WasmDecision {
  scheme_id: string;
  version: string;
  status: string;
  as_of: string;
  outcome: "eligible" | "ineligible" | "needs_info" | "not_in_force";
  missing_inputs: string[];
  criteria: Array<{ id: string; result: 0 | 1 | 2 }>;
  assurance: string;
  rulepack_digest: string;
  decision_digest: string;
}

declare global {
  interface Window {
    Go?: new () => { importObject: WebAssembly.Imports; run(instance: WebAssembly.Instance): void };
    kenriEvaluate?: (rulepackJson: string, inputsJson: string, asOf: string) => string;
  }
}

let wasmReady: Promise<boolean> | null = null;

/**
 * Lazy-loads kenri.wasm on demand (ADR-0001/ADR-0002). Returns false if WASM
 * assets are unavailable so callers can show an explicit error.
 */
export async function ensureWasmEngine(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (typeof window.kenriEvaluate === "function") return true;
  if (wasmReady) return wasmReady;

  wasmReady = (async () => {
    try {
      if (!window.Go) return false;
      const go = new window.Go();
      const resp = await fetch("/kenri.wasm");
      if (!resp.ok) return false;
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
      void go.run(instance);
      return typeof window.kenriEvaluate === "function";
    } catch {
      return false;
    }
  })();
  const ready = await wasmReady;
  if (!ready) wasmReady = null;
  return ready;
}

export interface SharedScreeningProfile {
  region: string;
  age?: number;
  annualIncome?: number;
  student?: boolean;
  senior?: boolean;
}

export interface ScreenedSchemeResult {
  program: LiveProgram;
  decision: WasmDecision;
  missingInputs: Array<{ id: string; label: string }>;
}

export interface GroupedScreeningResults {
  eligible: ScreenedSchemeResult[];
  needsInfo: ScreenedSchemeResult[];
  ineligible: ScreenedSchemeResult[];
  skipped: Array<{ program: LiveProgram; reason: string }>;
}

interface RulepackInputSpec {
  id: string;
  type?: string;
}

interface RulepackSpec {
  id?: string;
  inputs?: RulepackInputSpec[];
  review_due?: string;
  provenance?: { review_by?: unknown };
}

function localIsoDate(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

/**
 * Maps shared in-tab profile fields onto a rulepack's declared input schema.
 * Unmatched or omitted inputs are left undefined so kenriEvaluate reports them
 * in decision.missing_inputs.
 */
export function mapProfileToRulepackInputs(
  profile: SharedScreeningProfile,
  rulepack: RulepackSpec,
): Record<string, number | boolean> {
  const answers: Record<string, number | boolean> = {};
  if (!Array.isArray(rulepack.inputs)) return answers;

  for (const input of rulepack.inputs) {
    if (!input || typeof input.id !== "string") continue;
    const { id, type } = input;

    if (id === "age" && (type === undefined || type === "int")) {
      if (typeof profile.age === "number" && Number.isFinite(profile.age) && profile.age >= 0) {
        answers[id] = Math.trunc(profile.age);
      }
    } else if ((id === "annual_family_income" || id === "income") && (type === undefined || type === "money" || type === "int")) {
      if (typeof profile.annualIncome === "number" && Number.isFinite(profile.annualIncome) && profile.annualIncome >= 0) {
        answers[id] = profile.annualIncome;
      }
    } else if ((id === "enrolled" || id === "student" || id === "is_student") && (type === undefined || type === "bool")) {
      if (typeof profile.student === "boolean") {
        answers[id] = profile.student;
      }
    } else if ((id === "senior" || id === "is_senior") && (type === undefined || type === "bool")) {
      if (typeof profile.senior === "boolean") {
        answers[id] = profile.senior;
      }
    }
  }

  return answers;
}

/**
 * Evaluates all matching regional LiveProgram rulepacks locally via kenri.wasm
 * and groups results into eligible, needsInfo, and ineligible buckets.
 */
export async function screenLivePrograms(
  programs: readonly LiveProgram[],
  profile: SharedScreeningProfile,
  asOf = localIsoDate(),
): Promise<GroupedScreeningResults> {
  const ready = await ensureWasmEngine();
  if (!ready || typeof window.kenriEvaluate !== "function") {
    throw new Error("WASM engine is unavailable.");
  }

  const grouped: GroupedScreeningResults = {
    eligible: [],
    needsInfo: [],
    ineligible: [],
    skipped: [],
  };

  const candidates = programs.filter(
    (program) => !profile.region || program.region === profile.region,
  );

  for (const program of candidates) {
    const rp = program.rulepack_spec as RulepackSpec | undefined;
    const qs = program.questions_spec;
    if (
      !rp ||
      typeof rp.id !== "string" ||
      !rp.id ||
      !Array.isArray(rp.inputs) ||
      !qs ||
      typeof qs !== "object" ||
      Array.isArray(qs) ||
      Object.keys(qs).length === 0
    ) {
      continue;
    }

    const reviewBy = typeof rp.provenance?.review_by === "string"
      ? rp.provenance.review_by
      : typeof rp.review_due === "string"
        ? rp.review_due
        : "2099-12-31";

    if (/^\d{4}-\d{2}-\d{2}$/.test(reviewBy) && asOf > reviewBy) {
      grouped.skipped.push({ program, reason: "due_for_review" });
      continue;
    }

    const inputs = mapProfileToRulepackInputs(profile, rp);
    try {
      const raw = window.kenriEvaluate(JSON.stringify(rp), JSON.stringify(inputs), asOf);
      const decision = JSON.parse(raw) as WasmDecision & { error?: string };
      if (decision.error) {
        grouped.skipped.push({ program, reason: decision.error });
        continue;
      }

      const missingInputs = (decision.missing_inputs ?? []).map((id) => ({
        id,
        label: qs[id]?.label ?? id,
      }));
      const entry: ScreenedSchemeResult = { program, decision, missingInputs };

      if (decision.outcome === "eligible") {
        grouped.eligible.push(entry);
      } else if (decision.outcome === "needs_info") {
        grouped.needsInfo.push(entry);
      } else if (decision.outcome === "ineligible") {
        grouped.ineligible.push(entry);
      } else {
        grouped.skipped.push({ program, reason: decision.outcome });
      }
    } catch {
      grouped.skipped.push({ program, reason: "evaluation_error" });
    }
  }

  return grouped;
}
