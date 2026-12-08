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

export type SkipReason = "due_for_review" | "not_in_force" | "evaluation_error" | "invalid_rulepack";

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  due_for_review: "Due for review",
  not_in_force: "Not currently in force",
  evaluation_error: "Evaluation error",
  invalid_rulepack: "Invalid rulepack",
};

export function formatScreeningSummary(results: GroupedScreeningResults): string {
  const evaluated =
    results.eligible.length + results.needsInfo.length + results.ineligible.length;
  const skipped = results.skipped.length;
  const total = evaluated + skipped;

  if (total === 0) {
    return "No checkable programs matched this region";
  }

  const evalWord = evaluated === 1 ? "program" : "programs";
  if (skipped === 0) {
    return `Screened ${evaluated} ${evalWord} in this tab`;
  }
  return `Evaluated ${evaluated} ${evalWord} (${skipped} skipped) across ${total} matching ${total === 1 ? "program" : "programs"} in this tab`;
}

export interface GroupedScreeningResults {
  eligible: ScreenedSchemeResult[];
  needsInfo: ScreenedSchemeResult[];
  ineligible: ScreenedSchemeResult[];
  skipped: Array<{ program: LiveProgram; reason: SkipReason }>;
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

export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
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
    } else if (id === "annual_family_income" && (type === undefined || type === "money" || type === "int")) {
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
    if (!rp && !qs) continue;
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
      grouped.skipped.push({ program, reason: "invalid_rulepack" });
      continue;
    }

    const hasInvalidInputSchema = rp.inputs.some((input) => {
      if (!input || typeof input.id !== "string" || !input.id) return true;
      const question = Object.hasOwn(qs, input.id) ? qs[input.id] : undefined;
      return !question || typeof question.label !== "string" || question.label.trim().length === 0;
    });
    if (hasInvalidInputSchema) {
      grouped.skipped.push({ program, reason: "invalid_rulepack" });
      continue;
    }

    const rawReviewBy = rp.provenance?.review_by !== undefined
      ? rp.provenance.review_by
      : rp.review_due !== undefined
        ? rp.review_due
        : "2099-12-31";

    if (typeof rawReviewBy !== "string" || !isValidCalendarDate(rawReviewBy)) {
      grouped.skipped.push({ program, reason: "invalid_rulepack" });
      continue;
    }

    if (asOf > rawReviewBy) {
      grouped.skipped.push({ program, reason: "due_for_review" });
      continue;
    }

    const inputs = mapProfileToRulepackInputs(profile, rp);
    try {
      const raw = window.kenriEvaluate(JSON.stringify(rp), JSON.stringify(inputs), asOf);
      const decision = JSON.parse(raw) as WasmDecision & { error?: string };
      if (decision.error) {
        grouped.skipped.push({ program, reason: "evaluation_error" });
        continue;
      }

      const rawMissing = Array.isArray(decision.missing_inputs) ? decision.missing_inputs : [];
      const missingInputs: Array<{ id: string; label: string }> = [];
      let hasUnlabeledMissingInput = false;
      for (const id of rawMissing) {
        const label = Object.hasOwn(qs, id) ? qs[id]?.label?.trim() : undefined;
        if (!label) {
          hasUnlabeledMissingInput = true;
          break;
        }
        missingInputs.push({ id, label });
      }
      if (hasUnlabeledMissingInput) {
        grouped.skipped.push({ program, reason: "invalid_rulepack" });
        continue;
      }

      const entry: ScreenedSchemeResult = { program, decision, missingInputs };

      if (decision.outcome === "eligible") {
        grouped.eligible.push(entry);
      } else if (decision.outcome === "needs_info") {
        grouped.needsInfo.push(entry);
      } else if (decision.outcome === "ineligible") {
        grouped.ineligible.push(entry);
      } else if (decision.outcome === "not_in_force") {
        grouped.skipped.push({ program, reason: "not_in_force" });
      } else {
        grouped.skipped.push({ program, reason: "evaluation_error" });
      }
    } catch {
      grouped.skipped.push({ program, reason: "evaluation_error" });
    }
  }

  return grouped;
}
