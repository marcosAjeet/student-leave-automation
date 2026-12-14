import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createAppServer } from "../server.js";
import { analyzeLeaveLocally } from "../src/agent.js";
import { createStore } from "../src/store.js";

const cleanups = [];

function createOfflineConfig(overrides = {}) {
  return {
    port: 0,
    geminiApiKey: "",
    geminiModel: "gemini-2.5-flash",
    openaiApiKey: "",
    openaiModel: "gpt-4o-mini",
    emailDeliveryMode: "simulated",
    resendApiKey: "",
    emailFrom: "",
    smtpHost: "",
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: "",
    smtpPass: "",
    smtpFrom: "",
    ...overrides
  };
}

function createSimulatedMailer() {
  return {
    getStatus() {
      return {
        configured: false,
        mode: "simulated",
        provider: "local-log",
        from: "",
        detail: "Simulated locally in test"
      };
    },
    async sendEmail() {
      return {
        deliveryStatus: "simulated",
        deliveryProvider: "local-log",
        deliveryDetail: "Simulated locally in test"
      };
    }
  };
}

async function startTestServer({
  config = createOfflineConfig(),
  mailer = createSimulatedMailer(),
  analyzer = async (payload) => analyzeLeaveLocally(payload)
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leave-api-"));
  const store = createStore(path.join(dir, "store.json"));
  const server = createAppServer({ store, analyzer, mailer, config });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  cleanups.push(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { baseUrl, store };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    await fn();
  }
});

describe("HTTP API & Static Server", () => {
  it("serves index.html and health endpoint", async () => {
    const { baseUrl } = await startTestServer();

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Student Leave Request Orchestrator/);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.policy.maxAutoApproveDays, 3);

    const cssRes = await fetch(`${baseUrl}/styles.css`);
    assert.equal(cssRes.status, 200);
    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    const tcRes = await fetch(`${baseUrl}/api/test-cases`);
    assert.equal(tcRes.status, 200);
    const tcJson = await tcRes.json();
    assert.equal(tcJson.testCases.length, 6);
  });

  it("blocks path traversal on static files", async () => {
    const { baseUrl } = await startTestServer();
    const res = await fetch(`${baseUrl}/../package.json`);
    assert.ok(res.status === 403 || res.status === 404);
  });

  it("executes full Quick Form workflow lifecycle over REST API", async () => {
    const { baseUrl } = await startTestServer();

    const submitRes = await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-041",
        studentName: "Priya Nair",
        studentEmail: "priya.nair@college.edu",
        startDate: "2026-12-16",
        endDate: "2026-12-16",
        leaveReason: "Some personal work outside campus.",
        urgentSameDay: true
      })
    });
    assert.equal(submitRes.status, 201);
    const { run } = await submitRes.json();
    assert.equal(run.status, "WAITING_HUMAN");

    const resolveRes = await fetch(
      `${baseUrl}/api/quick-forms/${encodeURIComponent(run.quickFormId)}/resolve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision: "APPROVE",
          reviewerName: "Dr. Menon",
          facultyComment: "Approved for today."
        })
      }
    );
    assert.equal(resolveRes.status, 200);
    const resolved = await resolveRes.json();
    assert.equal(resolved.run.outcome, "FACULTY_APPROVED");

    // Second resolve should return 409 conflict
    const conflictRes = await fetch(
      `${baseUrl}/api/quick-forms/${encodeURIComponent(run.quickFormId)}/resolve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "REJECT" })
      }
    );
    assert.equal(conflictRes.status, 409);
  });

  it("resets demo state cleanly", async () => {
    const { baseUrl } = await startTestServer();

    await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-014",
        studentName: "Aarav Sharma",
        studentEmail: "aarav@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-15",
        leaveReason: "High fever and doctor advised rest."
      })
    });

    const resetRes = await fetch(`${baseUrl}/api/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(resetRes.status, 200);
    const resetData = await resetRes.json();
    assert.equal(resetData.runs.length, 0);
    assert.equal(resetData.students["STU-2026-014"].leaveDaysUsed, 2);
  });
});

describe("R4 Policy Configurator & Student Manager API", () => {
  it("reads and validates GET/PATCH/PUT /api/policy and affects subsequent leave runs", async () => {
    const { baseUrl } = await startTestServer();

    const getRes = await fetch(`${baseUrl}/api/policy`);
    assert.equal(getRes.status, 200);
    const { policy: initialPolicy } = await getRes.json();
    assert.equal(initialPolicy.maxAutoApproveDays, 3);
    assert.equal(initialPolicy.minAttendancePct, 75);

    const invalidPayloads = [
      [],
      {},
      { unknownField: 5 },
      { maxAutoApproveDays: null },
      { minAttendancePct: true },
      { maxAutoApproveDays: "" },
      { maxAutoApproveDays: "   " },
      { maxAutoApproveDays: "abc" },
      { maxAutoApproveDays: 0 },
      { maxAutoApproveDays: 31 },
      { minAttendancePct: -1 },
      { minAttendancePct: 101 },
      { maxSameDayReviewDays: 0 },
      { maxSemesterLeaveDays: 91 },
      { maxRunDurationHours: 169 }
    ];

    for (const payload of invalidPayloads) {
      const badPatch = await fetch(`${baseUrl}/api/policy`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      assert.equal(badPatch.status, 400, `Expected 400 for PATCH ${JSON.stringify(payload)}`);

      const badPut = await fetch(`${baseUrl}/api/policy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      assert.equal(badPut.status, 400, `Expected 400 for PUT ${JSON.stringify(payload)}`);
    }

    // Default policy rejects Rohan (71% attendance, 4 days leave) from auto-approve
    const beforeRes = await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-027",
        studentName: "Rohan Verma",
        studentEmail: "rohan.verma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-17",
        leaveReason: "Attending my cousin's wedding in another city for 4 days.",
        urgentSameDay: false
      })
    });
    assert.equal(beforeRes.status, 201);
    const { run: beforeRun } = await beforeRes.json();
    assert.equal(beforeRun.outcome, "ASYNC_FACULTY_ESCALATION");

    // Relax policy live via PATCH /api/policy
    const patchRes = await fetch(`${baseUrl}/api/policy`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxAutoApproveDays: 5, minAttendancePct: 70 })
    });
    assert.equal(patchRes.status, 200);
    const { policy: patched } = await patchRes.json();
    assert.equal(patched.maxAutoApproveDays, 5);
    assert.equal(patched.minAttendancePct, 70);

    // PUT /api/policy also updates thresholds
    const putRes = await fetch(`${baseUrl}/api/policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxSemesterLeaveDays: 12 })
    });
    assert.equal(putRes.status, 200);
    const { policy: putPolicy } = await putRes.json();
    assert.equal(putPolicy.maxSemesterLeaveDays, 12);

    // Subsequent run for Rohan now auto-approves under the live policy
    const afterRes = await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-027",
        studentName: "Rohan Verma",
        studentEmail: "rohan.verma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-17",
        leaveReason: "Attending my cousin's wedding in another city for 4 days.",
        urgentSameDay: false
      })
    });
    assert.equal(afterRes.status, 201);
    const { run: afterRun } = await afterRes.json();
    assert.equal(afterRun.outcome, "AUTO_APPROVED");

    // Reset restores default policy
    const resetRes = await fetch(`${baseUrl}/api/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const resetData = await resetRes.json();
    assert.equal(resetData.policy.maxAutoApproveDays, 3);
    assert.equal(resetData.policy.minAttendancePct, 75);
  });

  it("supports POST /api/students add & update and returns 400 on invalid inputs", async () => {
    const { baseUrl } = await startTestServer();

    const invalidStudents = [
      { studentName: "Missing ID" },
      { studentId: "   ", studentName: "Whitespace ID" },
      { studentId: 12345, studentName: "Numeric ID" },
      { studentId: "STU-2026-777" },
      { studentId: "STU-2026-777", studentName: "   " },
      { studentId: "STU-2026-777", studentName: 999 },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: null },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: true },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: "" },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: "   " },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: "abc" },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: -5 },
      { studentId: "STU-2026-777", studentName: "Test", attendancePct: 105 },
      { studentId: "STU-2026-777", studentName: "Test", leaveDaysUsed: null },
      { studentId: "STU-2026-777", studentName: "Test", leaveDaysUsed: false },
      { studentId: "STU-2026-777", studentName: "Test", leaveDaysUsed: "" },
      { studentId: "STU-2026-777", studentName: "Test", leaveDaysUsed: -1 }
    ];

    for (const payload of invalidStudents) {
      const res = await fetch(`${baseUrl}/api/students`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      assert.equal(res.status, 400, `Expected 400 for student payload ${JSON.stringify(payload)}`);
    }

    // Add new student (with defaults when attendancePct & leaveDaysUsed omitted)
    const addRes = await fetch(`${baseUrl}/api/students`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: " stu-2026-777 ",
        studentName: "Neha Gupta",
        studentEmail: "NEHA@COLLEGE.EDU",
        department: "Biotech",
        advisorEmail: "ADV.BIO@COLLEGE.EDU"
      })
    });
    assert.equal(addRes.status, 200);
    const { student: created } = await addRes.json();
    assert.equal(created.studentId, "STU-2026-777");
    assert.equal(created.studentEmail, "neha@college.edu");
    assert.equal(created.attendancePct, 85);
    assert.equal(created.leaveDaysUsed, 0);

    // Update existing student
    const updateRes = await fetch(`${baseUrl}/api/students`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-777",
        studentName: "Neha Gupta-Updated",
        attendancePct: 94,
        leaveDaysUsed: 3,
        department: "Data Science"
      })
    });
    assert.equal(updateRes.status, 200);
    const { student: updated } = await updateRes.json();
    assert.equal(updated.studentName, "Neha Gupta-Updated");
    assert.equal(updated.attendancePct, 94);
    assert.equal(updated.leaveDaysUsed, 3);
    assert.equal(updated.department, "Data Science");
  });
});

describe("R5 Run/Email Filtering & Ledger Export API", () => {
  it("filters GET /api/runs and GET /api/emails by q, status, and category including runId-enriched emails", async () => {
    const { baseUrl, store } = await startTestServer();

    // Medical auto-approved run (Aarav)
    await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-014",
        studentName: "Aarav Sharma",
        studentEmail: "aarav.sharma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-15",
        leaveReason: "High fever and doctor advised rest."
      })
    });

    // Event auto-approved run (Priya)
    await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-041",
        studentName: "Priya Nair",
        studentEmail: "priya.nair@college.edu",
        startDate: "2026-12-18",
        endDate: "2026-12-19",
        leaveReason: "Attending a 2-day National Inter-College Hackathon."
      })
    });

    // Missing details run (category n/a)
    await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-014",
        studentName: "Aarav Sharma",
        studentEmail: "aarav.sharma@college.edu",
        startDate: "2026-12-20",
        endDate: "",
        leaveReason: ""
      })
    });

    // Legacy run + legacy email without studentId/category/deliveryStatus
    const legacyRunId = "run_legacy01";
    store.saveRun({
      runId: legacyRunId,
      status: "COMPLETED",
      outcome: "AUTO_APPROVED",
      createdAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:00:05.000Z",
      expiresAt: "2026-12-02T10:00:00.000Z",
      input: {
        studentId: "STU-LEGACY-99",
        studentName: "Legacy Scholar",
        studentEmail: "legacy.scholar@college.edu"
      },
      student: { studentId: "STU-LEGACY-99" },
      ai: { category: "medical" },
      rules: { routingDecision: "AUTO_APPROVE" },
      quickFormId: null,
      trace: []
    });
    store.addEmail({
      runId: legacyRunId,
      to: "legacy.scholar@college.edu",
      recipientRole: "student",
      template: "AUTO_APPROVED",
      subject: "Legacy approval notice",
      body: "Legacy body"
    });

    // GET /api/runs filters
    const runsByQuery = await (await fetch(`${baseUrl}/api/runs?q=priya`)).json();
    assert.equal(runsByQuery.runs.length, 1);
    assert.equal(runsByQuery.runs[0].input.studentId, "STU-2026-041");

    const runsByOutcome = await (await fetch(`${baseUrl}/api/runs?status=MISSING_DETAILS_REQUESTED`)).json();
    assert.equal(runsByOutcome.runs.length, 1);
    assert.equal(runsByOutcome.runs[0].outcome, "MISSING_DETAILS_REQUESTED");

    const runsByCat = await (await fetch(`${baseUrl}/api/runs?category=medical`)).json();
    assert.equal(runsByCat.runs.length, 2);

    const runsByNaCat = await (await fetch(`${baseUrl}/api/runs?category=n/a`)).json();
    assert.equal(runsByNaCat.runs.length, 1);

    // GET /api/emails filters + runId enrichment
    const emailsLegacy = await (
      await fetch(`${baseUrl}/api/emails?q=STU-LEGACY-99&status=simulated&category=medical`)
    ).json();
    assert.equal(emailsLegacy.emails.length, 1);
    assert.equal(emailsLegacy.emails[0].runId, legacyRunId);
    assert.equal(emailsLegacy.emails[0].studentId, "STU-LEGACY-99");
    assert.equal(emailsLegacy.emails[0].studentName, "Legacy Scholar");
    assert.equal(emailsLegacy.emails[0].category, "medical");
    assert.equal(emailsLegacy.emails[0].deliveryStatus, "simulated");

    const emailsEvent = await (await fetch(`${baseUrl}/api/emails?category=event`)).json();
    assert.equal(emailsEvent.emails.length, 1);
    assert.match(emailsEvent.emails[0].to, /priya\.nair/i);

    const emailsMissingTemplate = await (
      await fetch(`${baseUrl}/api/emails?status=MISSING_DETAILS`)
    ).json();
    assert.equal(emailsMissingTemplate.emails.length, 1);
  });

  it("exports approved leave ledger as JSON and RFC-4180 CSV with formula-injection neutralization", async () => {
    const { baseUrl, store } = await startTestServer();

    store.recordApprovedLeave({
      runId: "run_csv_1",
      studentId: "STU-2026-014",
      studentName: '=CMD("calc"), "Aarav"',
      department: "+Engineering\tDept",
      startDate: "2026-12-14",
      endDate: "2026-12-15",
      daysRequested: 2,
      category: "medical",
      approvedBy: "@Auto"
    });
    store.recordApprovedLeave({
      runId: "run_csv_2",
      studentId: "STU-2026-041",
      studentName: "-Evil\nLine",
      department: "IT",
      startDate: "2026-12-16",
      endDate: "2026-12-16",
      daysRequested: 1,
      category: "event",
      approvedBy: "Prof. Rao"
    });

    // JSON export
    const jsonRes = await fetch(`${baseUrl}/api/ledger/export?format=json`);
    assert.equal(jsonRes.status, 200);
    assert.match(jsonRes.headers.get("content-type") || "", /application\/json/i);
    assert.match(
      jsonRes.headers.get("content-disposition") || "",
      /attachment;\s*filename="approved-leave-ledger\.json"/i
    );
    const jsonPayload = await jsonRes.json();
    assert.equal(jsonPayload.count, 2);
    assert.equal(jsonPayload.ledger.length, 2);
    assert.ok(jsonPayload.exportedAt);

    // CSV export
    const csvRes = await fetch(`${baseUrl}/api/ledger/export?format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("content-type") || "", /text\/csv/i);
    assert.match(
      csvRes.headers.get("content-disposition") || "",
      /attachment;\s*filename="approved-leave-ledger\.csv"/i
    );
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("\r\n"), "Expected CRLF line endings");
    assert.ok(
      csvText.startsWith(
        "ledgerId,runId,studentId,studentName,department,startDate,endDate,daysRequested,category,approvedBy,totalUsedAfter,recordedAt\r\n"
      )
    );
    // Formula neutralization + RFC-4180 quote doubling
    assert.ok(csvText.includes('"\'=CMD(""calc""), ""Aarav"""'));
    assert.ok(csvText.includes('"\'+Engineering\tDept"'));
    assert.ok(csvText.includes("'@Auto") || csvText.includes('"\'@Auto"'));
    assert.ok(csvText.includes('"\'-Evil\nLine"'));

    // Unsupported format -> 400
    const badRes = await fetch(`${baseUrl}/api/ledger/export?format=xml`);
    assert.equal(badRes.status, 400);
    const badJson = await badRes.json();
    assert.ok(badJson.error);
  });
});

describe("R6 Live LLM Test & Email Status/Test API", () => {
  it("reports offline status on POST /api/llm/test when no LLM keys are configured", async () => {
    const { baseUrl } = await startTestServer();
    const res = await fetch(`${baseUrl}/api/llm/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.equal(data.configured, false);
    assert.equal(data.provider, "local-nlp (offline)");
    assert.equal(data.latencyMs, 0);
  });

  it("handles injected config+analyzer live success and fallback on POST /api/llm/test without leaking API keys", async () => {
    const secretKey = "AIza-SUPER-SECRET-TEST-KEY";

    // Success path
    const { baseUrl: liveUrl } = await startTestServer({
      config: createOfflineConfig({ geminiApiKey: secretKey, geminiModel: "gemini-2.5-flash" }),
      analyzer: async () => ({
        category: "medical",
        isUnclear: false,
        isSensitive: false,
        confidence: 0.96,
        facultySummary: "Medical leave",
        studentExplanation: "Get well soon",
        provider: "gemini:gemini-2.5-flash"
      })
    });

    const liveRes = await fetch(`${liveUrl}/api/llm/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(liveRes.status, 200);
    const liveBody = await liveRes.text();
    assert.equal(liveBody.includes(secretKey), false);
    const liveData = JSON.parse(liveBody);
    assert.equal(liveData.ok, true);
    assert.equal(liveData.configured, true);
    assert.equal(liveData.provider, "gemini:gemini-2.5-flash");
    assert.equal(liveData.sampleCategory, "medical");

    // Fallback path
    const { baseUrl: fallbackUrl } = await startTestServer({
      config: createOfflineConfig({ geminiApiKey: secretKey, geminiModel: "gemini-2.5-flash" }),
      analyzer: async () => ({
        category: "medical",
        isUnclear: false,
        isSensitive: false,
        confidence: 0.88,
        facultySummary: "Fallback",
        studentExplanation: "Fallback",
        provider: "local-nlp",
        fallbackReason: `Upstream error for ?key=${secretKey}`
      })
    });

    const fbRes = await fetch(`${fallbackUrl}/api/llm/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(fbRes.status, 200);
    const fbBody = await fbRes.text();
    assert.equal(fbBody.includes(secretKey), false);
    const fbData = JSON.parse(fbBody);
    assert.equal(fbData.ok, false);
    assert.equal(fbData.configured, true);
    assert.equal(fbData.fallbackProvider, "local-nlp");
  });

  it("exposes GET /api/email/status and validates/handles POST /api/email/test without leaking secrets", async () => {
    const { baseUrl: offUrl } = await startTestServer();

    const statusRes = await fetch(`${offUrl}/api/email/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.configured, false);
    assert.equal(status.provider, "local-log");

    const offTestRes = await fetch(`${offUrl}/api/email/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(offTestRes.status, 200);
    const offTest = await offTestRes.json();
    assert.equal(offTest.ok, false);
    assert.equal(offTest.configured, false);

    // Invalid / CRLF email validation -> 400
    for (const badTo of ["not-an-email", "a@b.com\r\nBcc: evil@x.com", "a@b.com\nX: y", 123, ""]) {
      const badRes = await fetch(`${offUrl}/api/email/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: badTo })
      });
      assert.equal(badRes.status, 400, `Expected 400 for to=${JSON.stringify(badTo)}`);
    }

    // Configured mailer path + secret non-leak check
    const secretSmtpPass = "smtp-super-secret-pass";
    const secretResendKey = "re_super_secret_key";
    let sentTo = null;
    const configuredMailer = {
      getStatus() {
        return {
          configured: true,
          mode: "smtp",
          provider: "smtp",
          from: "leave@college.edu",
          detail: "SMTP configured (smtp.college.edu:587)"
        };
      },
      async sendEmail(record) {
        sentTo = record.to;
        return {
          deliveryStatus: "sent",
          deliveryProvider: "smtp",
          deliveryDetail: "250 OK"
        };
      }
    };

    const { baseUrl: onUrl } = await startTestServer({
      config: createOfflineConfig({
        smtpHost: "smtp.college.edu",
        smtpPass: secretSmtpPass,
        resendApiKey: secretResendKey
      }),
      mailer: configuredMailer
    });

    // Check readiness without 'to'
    const readyRes = await fetch(`${onUrl}/api/email/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(readyRes.status, 200);
    const readyData = await readyRes.json();
    assert.equal(readyData.ok, true);
    assert.equal(readyData.configured, true);

    // Send test email with valid 'to'
    const sendRes = await fetch(`${onUrl}/api/email/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "faculty.test@college.edu" })
    });
    assert.equal(sendRes.status, 200);
    const sendText = await sendRes.text();
    assert.equal(sendText.includes(secretSmtpPass), false);
    assert.equal(sendText.includes(secretResendKey), false);
    const sendData = JSON.parse(sendText);
    assert.equal(sendData.ok, true);
    assert.equal(sendData.deliveryStatus, "sent");
    assert.equal(sentTo, "faculty.test@college.edu");

    // Ensure /api/health and /api/state also never leak secrets
    const healthText = await (await fetch(`${onUrl}/api/health`)).text();
    const stateText = await (await fetch(`${onUrl}/api/state`)).text();
    assert.equal(healthText.includes(secretSmtpPass), false);
    assert.equal(stateText.includes(secretSmtpPass), false);
    assert.equal(healthText.includes(secretResendKey), false);
    assert.equal(stateText.includes(secretResendKey), false);
  });

  it("regression: POST /api/email/test redacts secrets in deliveryDetail as well as message", async () => {
    const secretSmtpPass = "smtp-pass-in-detail-999";
    const secretResendKey = "re_key_in_detail_999";
    const leakyMailer = {
      getStatus() {
        return {
          configured: true,
          mode: "smtp",
          provider: "smtp",
          from: "leave@college.edu",
          detail: "SMTP configured"
        };
      },
      async sendEmail() {
        return {
          deliveryStatus: "failed",
          deliveryProvider: "smtp",
          deliveryDetail: `Auth error password=${secretSmtpPass} token=${secretResendKey}`
        };
      }
    };

    const { baseUrl } = await startTestServer({
      config: createOfflineConfig({
        emailDeliveryMode: "smtp",
        smtpHost: "smtp.college.edu",
        smtpPass: secretSmtpPass,
        resendApiKey: secretResendKey
      }),
      mailer: leakyMailer
    });

    const res = await fetch(`${baseUrl}/api/email/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "faculty@college.edu" })
    });
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.equal(bodyText.includes(secretSmtpPass), false, "smtpPass leaked in /api/email/test response");
    assert.equal(bodyText.includes(secretResendKey), false, "resendApiKey leaked in /api/email/test response");
  });

  it("regression: POST /api/leave-requests rejects non-object JSON null with 400 instead of 500", async () => {
    const { baseUrl } = await startTestServer();
    const res = await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null"
    });
    assert.equal(res.status, 400);
  });

  it("regression: UI category filter selects include all valid analyzer categories including 'other'", async () => {
    const { baseUrl } = await startTestServer();
    const html = await (await fetch(`${baseUrl}/`)).text();
    const runCatHtml = html.match(/id="runCategoryFilter"[\s\S]*?<\/select>/)?.[0] || "";
    const emailCatHtml = html.match(/id="emailCategoryFilter"[\s\S]*?<\/select>/)?.[0] || "";
    for (const cat of ["medical", "family", "event", "other", "unclear", "n/a"]) {
      assert.ok(runCatHtml.includes(`value="${cat}"`), `runCategoryFilter missing option "${cat}"`);
      assert.ok(emailCatHtml.includes(`value="${cat}"`), `emailCategoryFilter missing option "${cat}"`);
    }
  });

  it("regression: createAppServer forwards injected config to workflow engine analyzer calls", async () => {
    const customConfig = createOfflineConfig({
      geminiApiKey: "injected-test-key",
      geminiModel: "gemini-2.5-flash"
    });
    let seenConfig = null;
    const { baseUrl } = await startTestServer({
      config: customConfig,
      analyzer: async (_payload, opts) => {
        seenConfig = opts?.config;
        return {
          category: "medical",
          isUnclear: false,
          isSensitive: false,
          confidence: 0.95,
          facultySummary: "Medical leave",
          studentExplanation: "Get well soon.",
          provider: "gemini:gemini-2.5-flash"
        };
      }
    });

    const res = await fetch(`${baseUrl}/api/leave-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studentId: "STU-2026-014",
        studentName: "Aarav Sharma",
        studentEmail: "aarav.sharma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-15",
        leaveReason: "High fever and doctor advised rest."
      })
    });
    assert.equal(res.status, 201);
    assert.equal(seenConfig, customConfig);
    assert.equal(seenConfig?.geminiApiKey, "injected-test-key");
  });
});
