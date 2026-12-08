"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { programDetailHref, toCheckFromLive, type LiveProgram } from "../lib/cloud-programs";
import {
  SKIP_REASON_LABELS,
  formatScreeningSummary,
  screenLivePrograms,
  type GroupedScreeningResults,
  type ScreenedSchemeResult,
  type SharedScreeningProfile,
  type SkipReason,
} from "../lib/wasm-engine";
import { Icon } from "./ui-icon";

type TriState = "" | "yes" | "no";

function parseTriState(value: TriState): boolean | undefined {
  if (value === "yes") return true;
  if (value === "no") return false;
  return undefined;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function SchemeResultCard({
  entry,
  outcomeTag,
}: {
  entry: ScreenedSchemeResult;
  outcomeTag: string;
}) {
  const { program, missingInputs } = entry;
  return (
    <li className="panel program-card">
      <div className="card-top">
        <span className={entry.decision.outcome === "eligible" ? "tag check-tag" : "tag"}>
          {outcomeTag}
        </span>
      </div>
      <p className="card-meta">
        {program.region} <span aria-hidden="true">·</span> {program.category}
      </p>
      <h6>
        <Link href={programDetailHref(program.id)} prefetch={false}>
          {program.title}
        </Link>
      </h6>
      <p className="card-description">{program.authority}</p>
      {missingInputs.length > 0 && (
        <div className="missing-answers">
          <p><strong>Needed to complete this check</strong></p>
          <ul>
            {missingInputs.map((item) => (
              <li key={item.id}>{item.label}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="card-actions">
        <Link className="card-save" href={programDetailHref(program.id)} prefetch={false}>
          Open full check
        </Link>
        <span className="card-arrow">
          <Icon name="arrow" />
        </span>
      </div>
    </li>
  );
}

function SkippedSchemeCard({
  program,
  reason,
}: {
  program: LiveProgram;
  reason: SkipReason;
}) {
  return (
    <li className="panel program-card">
      <div className="card-top">
        <span className="tag">{SKIP_REASON_LABELS[reason]}</span>
      </div>
      <p className="card-meta">
        {program.region} <span aria-hidden="true">·</span> {program.category}
      </p>
      <h6>
        <Link href={programDetailHref(program.id)} prefetch={false}>
          {program.title}
        </Link>
      </h6>
      <p className="card-description">{program.authority}</p>
      <div className="card-actions">
        <Link className="card-save" href={programDetailHref(program.id)} prefetch={false}>
          View official guidance
        </Link>
        <span className="card-arrow">
          <Icon name="arrow" />
        </span>
      </div>
    </li>
  );
}

export function LifeEventScreener({
  programs,
  regions,
  loading,
}: {
  programs: readonly LiveProgram[];
  regions: readonly string[];
  loading: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [region, setRegion] = useState("");
  const [age, setAge] = useState("");
  const [annualIncome, setAnnualIncome] = useState("");
  const [student, setStudent] = useState<TriState>("");
  const [senior, setSenior] = useState<TriState>("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(false);
  const [results, setResults] = useState<GroupedScreeningResults>();
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (open && results) resultsHeading.current?.focus();
  }, [open, results]);

  const checkableCount = programs.filter(
    (program) => (!region || program.region === region) && Boolean(toCheckFromLive(program)),
  ).length;

  function clearResults() {
    setResults(undefined);
    setError(false);
  }

  function resetProfile() {
    setRegion("");
    setAge("");
    setAnnualIncome("");
    setStudent("");
    setSenior("");
    clearResults();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearResults();
    setRunning(true);

    const profile: SharedScreeningProfile = {
      region,
      age: parseOptionalNumber(age),
      annualIncome: parseOptionalNumber(annualIncome),
      student: parseTriState(student),
      senior: parseTriState(senior),
    };

    try {
      const grouped = await screenLivePrograms(programs, profile);
      setResults(grouped);
    } catch {
      setError(true);
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="panel checker" aria-labelledby="life-event-screener-heading">
      <header className="checker-header">
        <div>
          <h3 id="life-event-screener-heading">Multi-scheme Life-Event screening</h3>
          <p className="muted">
            <Icon name="shield" /> Answer once to screen all matching regional programs locally in this tab.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          aria-expanded={open}
          aria-controls="life-event-screener-panel"
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "Hide screener" : "Screen multiple programs"}
        </button>
      </header>

      <div id="life-event-screener-panel" hidden={!open}>
        {open && (
          <>
            <form onSubmit={submit} onReset={resetProfile}>
              <fieldset className="question-list" disabled={loading || running}>
                <div className="filters">
                  <label>
                    Country or region
                    <select
                      value={region}
                      onChange={(event) => {
                        setRegion(event.target.value);
                        clearResults();
                      }}
                    >
                      <option value="">All regions</option>
                      {regions.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Age
                    <input
                      type="number"
                      min={0}
                      max={130}
                      step={1}
                      inputMode="numeric"
                      placeholder="Enter age"
                      value={age}
                      onChange={(event) => {
                        setAge(event.target.value);
                        clearResults();
                      }}
                    />
                  </label>
                  <label>
                    Annual household income
                    <input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      placeholder="Enter annual income"
                      value={annualIncome}
                      onChange={(event) => {
                        setAnnualIncome(event.target.value);
                        clearResults();
                      }}
                    />
                  </label>
                </div>

                <fieldset className="question">
                  <legend>Currently enrolled as a student?</legend>
                  <div className="answer-options">
                    {(
                      [
                        ["yes", "Yes"],
                        ["no", "No"],
                        ["", "Not sure"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={label}>
                        <input
                          type="radio"
                          name="screener-student"
                          value={value}
                          checked={student === value}
                          onChange={() => {
                            setStudent(value);
                            clearResults();
                          }}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="question">
                  <legend>Senior / retirement age status?</legend>
                  <div className="answer-options">
                    {(
                      [
                        ["yes", "Yes"],
                        ["no", "No"],
                        ["", "Not sure"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={label}>
                        <input
                          type="radio"
                          name="screener-senior"
                          value={value}
                          checked={senior === value}
                          onChange={() => {
                            setSenior(value);
                            clearResults();
                          }}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <p className="form-hint">
                  {loading
                    ? "Loading regional programs…"
                    : `${checkableCount} ${checkableCount === 1 ? "program" : "programs"} with local checks available${region ? ` in ${region}` : ""}.`}
                </p>
                <div className="actions">
                  <button className="primary" type="submit" disabled={loading || running || checkableCount === 0}>
                    {running ? "Screening…" : "Screen matching programs"} <Icon name="arrow" />
                  </button>
                  <button className="secondary" type="reset">
                    Clear profile
                  </button>
                </div>
              </fieldset>

              {error && (
                <p className="checker-message" role="alert">
                  The local WASM screener could not run. Try again or open individual program checks.
                </p>
              )}
            </form>

            <section aria-live="polite" aria-atomic="true">
              {results && (
                <div className="result" data-outcome={results.eligible.length > 0 ? "eligible" : "needs_info"}>
                  <p className="eyebrow">Local screening summary</p>
                  <h4 ref={resultsHeading} tabIndex={-1}>
                    {formatScreeningSummary(results)}
                  </h4>

                  {results.eligible.length > 0 && (
                    <div className="missing-answers">
                      <h5>Eligible ({results.eligible.length})</h5>
                      <ul className="program-grid">
                        {results.eligible.map((entry) => (
                          <SchemeResultCard key={entry.program.id} entry={entry} outcomeTag="Eligible" />
                        ))}
                      </ul>
                    </div>
                  )}

                  {results.needsInfo.length > 0 && (
                    <div className="missing-answers">
                      <h5>Needs more information ({results.needsInfo.length})</h5>
                      <ul className="program-grid">
                        {results.needsInfo.map((entry) => (
                          <SchemeResultCard key={entry.program.id} entry={entry} outcomeTag="Needs info" />
                        ))}
                      </ul>
                    </div>
                  )}

                  {results.ineligible.length > 0 && (
                    <div className="missing-answers">
                      <h5>Ineligible ({results.ineligible.length})</h5>
                      <ul className="program-grid">
                        {results.ineligible.map((entry) => (
                          <SchemeResultCard key={entry.program.id} entry={entry} outcomeTag="Ineligible" />
                        ))}
                      </ul>
                    </div>
                  )}

                  {results.skipped.length > 0 && (
                    <div className="missing-answers">
                      <h5>Skipped ({results.skipped.length})</h5>
                      <ul className="program-grid">
                        {results.skipped.map(({ program, reason }) => (
                          <SkippedSchemeCard key={program.id} program={program} reason={reason} />
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </section>
  );
}
