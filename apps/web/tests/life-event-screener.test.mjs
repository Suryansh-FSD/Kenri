import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mapProfileToRulepackInputs, screenLivePrograms } from "../src/lib/wasm-engine.ts";

function setupWasmRuntime() {
  const output = new URL("../out/", import.meta.url);
  const readAsset = (name) => readFileSync(new URL(name, output));
  const checks = JSON.parse(readAsset("checks.json"));
  createRequire(import.meta.url)(fileURLToPath(new URL("kenri-wasm-runtime.js", output)));
  globalThis.window = globalThis;
  const go = new globalThis.Go();
  return WebAssembly.instantiate(readAsset("kenri.wasm"), go.importObject).then(({ instance }) => {
    void go.run(instance);
    return checks;
  });
}

test("mapProfileToRulepackInputs maps only declared schema inputs", () => {
  const inputs = mapProfileToRulepackInputs(
    {
      region: "India",
      age: 20.8,
      annualIncome: 300000,
      student: true,
      senior: false,
    },
    {
      inputs: [
        { id: "age", type: "int" },
        { id: "annual_family_income", type: "money" },
        { id: "enrolled", type: "bool" },
        { id: "percentage_12th", type: "int" },
      ],
    },
  );

  assert.deepEqual(inputs, {
    age: 20,
    annual_family_income: 300000,
    enrolled: true,
  });
  assert.equal(Object.hasOwn(inputs, "percentage_12th"), false);
  assert.equal(Object.hasOwn(inputs, "senior"), false);
});

test("screenLivePrograms groups outcomes, maps missing_inputs labels, and makes zero network calls", async (context) => {
  globalThis.window = globalThis;
  const prevEvaluate = globalThis.kenriEvaluate;

  const livePrograms = [
    {
      id: "uk-student-grant",
      title: "UK Student Support Grant",
      region: "UK",
      category: "Education",
      authority: "Student Support",
      description: "Support for enrolled students.",
      source: "https://example.gov.uk/student-grant",
      published_at: "2026-12-06T00:00:00Z",
      questions_spec: {
        annual_family_income: { label: "Annual household income" },
        enrolled: { label: "Are you currently enrolled?" },
      },
      rulepack_spec: {
        id: "uk.example.student-grant",
        review_due: "2099-12-31",
        inputs: [
          { id: "annual_family_income", type: "money" },
          { id: "enrolled", type: "bool" },
        ],
      },
    },
    {
      id: "uk-tv-licence",
      title: "Over-75 TV Licence",
      region: "UK",
      category: "Older adults",
      authority: "TV Licensing",
      description: "Free TV licence.",
      source: "https://example.gov.uk/tv-licence",
      published_at: "2026-12-06T00:00:00Z",
      questions_spec: {
        age: { label: "How old are you?" },
        receives_pension_credit: { label: "Do you receive Pension Credit?" },
      },
      rulepack_spec: {
        id: "uk.tv-licensing.over-75",
        review_due: "2099-12-31",
        inputs: [
          { id: "age", type: "int" },
          { id: "receives_pension_credit", type: "bool" },
        ],
      },
    },
    {
      id: "uk-expired",
      title: "Expired Check",
      region: "UK",
      category: "Health",
      authority: "NHS",
      description: "Due for review.",
      source: "https://example.gov.uk/expired",
      published_at: "2026-12-06T00:00:00Z",
      questions_spec: { age: { label: "Age" } },
      rulepack_spec: {
        id: "uk.expired",
        review_due: "2025-01-01",
        inputs: [{ id: "age", type: "int" }],
      },
    },
    {
      id: "ca-dental",
      title: "Canadian Dental Care",
      region: "Canada",
      category: "Health",
      authority: "Canada",
      description: "Other region.",
      source: "https://example.gc.ca/dental",
      published_at: "2026-12-06T00:00:00Z",
      questions_spec: { age: { label: "Age" } },
      rulepack_spec: {
        id: "ca.dental",
        review_due: "2099-12-31",
        inputs: [{ id: "age", type: "int" }],
      },
    },
  ];

  globalThis.kenriEvaluate = (rpJson, inputsJson, asOf) => {
    const rp = JSON.parse(rpJson);
    const inputs = JSON.parse(inputsJson);
    if (rp.id === "uk.example.student-grant") {
      return JSON.stringify({
        scheme_id: rp.id,
        version: "0.1.0",
        status: "draft",
        as_of: asOf,
        outcome: inputs.enrolled ? "eligible" : "ineligible",
        missing_inputs: [],
        criteria: [],
        assurance: "test",
        rulepack_digest: "0".repeat(64),
        decision_digest: "0".repeat(64),
      });
    }
    return JSON.stringify({
      scheme_id: rp.id,
      version: "0.1.0",
      status: "draft",
      as_of: asOf,
      outcome: inputs.age >= 75 ? "needs_info" : "ineligible",
      missing_inputs: inputs.age >= 75 ? ["receives_pension_credit"] : [],
      criteria: [],
      assurance: "test",
      rulepack_digest: "0".repeat(64),
      decision_digest: "0".repeat(64),
    });
  };

  const fetchMock = context.mock.method(globalThis, "fetch", async () => {
    throw new Error("Network requests are forbidden during local screening");
  });

  try {
    const res = await screenLivePrograms(
      livePrograms,
      { region: "UK", age: 80, annualIncome: 30000, student: true },
      "2026-12-08",
    );
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.deepEqual(res.eligible.map((r) => r.program.id), ["uk-student-grant"]);
    assert.deepEqual(res.needsInfo.map((r) => r.program.id), ["uk-tv-licence"]);
    assert.deepEqual(res.needsInfo[0].missingInputs, [
      { id: "receives_pension_credit", label: "Do you receive Pension Credit?" },
    ]);
    assert.equal(res.ineligible.length, 0);
    assert.deepEqual(res.skipped.map((s) => s.program.id), ["uk-expired"]);
  } finally {
    globalThis.kenriEvaluate = prevEvaluate;
  }
});

const hasBuiltWasm = existsSync(new URL("../out/kenri.wasm", import.meta.url));
test(
  "screenLivePrograms evaluates real kenri.wasm rulepacks when built",
  { skip: !hasBuiltWasm && "apps/web/out/kenri.wasm not built (requires Go)" },
  async (context) => {
    const checks = await setupWasmRuntime();
    const livePrograms = [
      {
        id: "uk-tv-licence",
        title: "Over-75 TV Licence",
        region: "UK",
        category: "Older adults",
        authority: "TV Licensing",
        description: "Free TV licence.",
        source: "https://example.gov.uk/tv-licence",
        published_at: "2026-12-06T00:00:00Z",
        questions_spec: {
          age: { label: "How old are you?" },
          receives_pension_credit: { label: "Do you receive Pension Credit?" },
          partner_receives_pension_credit: { label: "Does your partner receive Pension Credit?" },
        },
        rulepack_spec: checks["tv-licence"].rulepack,
      },
    ];

    const fetchMock = context.mock.method(globalThis, "fetch", async () => {
      throw new Error("Network requests are forbidden during local screening");
    });

    const needsInfoRes = await screenLivePrograms(livePrograms, { region: "UK", age: 80 }, "2026-12-08");
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(needsInfoRes.needsInfo.length, 1);
    assert.deepEqual(
      needsInfoRes.needsInfo[0].missingInputs.map((m) => m.id),
      ["receives_pension_credit", "partner_receives_pension_credit"],
    );

    const ineligibleRes = await screenLivePrograms(livePrograms, { region: "UK", age: 70 }, "2026-12-08");
    assert.equal(ineligibleRes.ineligible.length, 1);
  },
);
