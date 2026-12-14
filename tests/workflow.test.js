import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { LEAVE_POLICY, ROOT_DIR } from "../src/config.js";
import { createStore } from "../src/store.js";
import { createWorkflowEngine } from "../src/workflow/engine.js";
import { validateLeaveInput } from "../src/workflow/nodes.js";

const testCases = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "test-cases.json"), "utf8")
).testCases;

const tempDirs = [];

function createSimulatedMailer() {
  return {
    getStatus() {
      return {
        configured: false,
        mode: "simulated",
        provider: "local-log",
        from: "",
        detail: "Simulated test mailer"
      };
    },
    async sendEmail() {
      return {
        deliveryStatus: "simulated",
        deliveryProvider: "local-log",
        deliveryDetail: "Simulated test mailer"
      };
    }
  };
}

function makeTempEngine({ mailer = createSimulatedMailer(), analyzer } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leave-wf-"));
  tempDirs.push(dir);
  const store = createStore(path.join(dir, "store.json"));
  const engine = createWorkflowEngine({ store, mailer, analyzer });
  return { store, engine };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Input validation", () => {
  it("rejects impossible calendar dates like 2026-02-30", () => {
    const res = validateLeaveInput({
      studentId: "STU-2026-014",
      studentName: "Aarav",
      studentEmail: "aarav@college.edu",
      startDate: "2026-02-30",
      endDate: "2026-03-01",
      leaveReason: "Fever and doctor advised rest"
    });
    assert.equal(res.isComplete, false);
    assert.ok(res.dateError.includes("valid calendar date"));
  });

  it("rejects endDate earlier than startDate", () => {
    const res = validateLeaveInput({
      studentId: "STU-2026-014",
      studentName: "Aarav",
      studentEmail: "aarav@college.edu",
      startDate: "2026-12-18",
      endDate: "2026-12-15",
      leaveReason: "Medical checkup"
    });
    assert.equal(res.isComplete, false);
    assert.ok(res.dateError.includes("earlier"));
  });
});

describe("Challenge 2 End-to-End Workflow", () => {
  it("TC1: Auto-approves eligible 2-day medical leave and updates ledger", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(testCases[0].input, { forceLocal: true });

    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "AUTO_APPROVED");
    assert.equal(run.ai.category, "medical");
    assert.equal(store.getStudent("STU-2026-014").leaveDaysUsed, 4);
    assert.equal(store.getState().emails.length, 1);
    assert.equal(store.getState().emails[0].template, "AUTO_APPROVED");
  });

  it("TC2: Auto-approves eligible 2-day hackathon event leave", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(testCases[1].input, { forceLocal: true });

    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "AUTO_APPROVED");
    assert.equal(run.ai.category, "event");
    assert.equal(store.getStudent("STU-2026-041").leaveDaysUsed, 3);
  });

  it("TC3: Requests missing details without calling AI and ends run cleanly", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(testCases[2].input, { forceLocal: true });

    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "MISSING_DETAILS_REQUESTED");
    assert.equal(run.ai, null);
    assert.equal(store.getState().emails[0].template, "MISSING_DETAILS");
  });

  it("TC4: Routes unclear reason to Quick Form and supports faculty approval", async () => {
    const { store, engine } = makeTempEngine();
    const pausedRun = await engine.submitLeaveRequest(testCases[3].input, { forceLocal: true });

    assert.equal(pausedRun.status, "WAITING_HUMAN");
    assert.equal(pausedRun.outcome, "PENDING_QUICK_FORM");
    assert.ok(pausedRun.quickFormId);

    const { task, run: completedRun } = engine.resolveQuickForm(pausedRun.quickFormId, {
      decision: "APPROVE",
      facultyComment: "Approved after quick chat.",
      reviewerName: "Prof. Rao"
    });

    assert.equal(task.status, "APPROVED");
    assert.equal(completedRun.status, "COMPLETED");
    assert.equal(completedRun.outcome, "FACULTY_APPROVED");
    assert.equal(store.getStudent("STU-2026-041").leaveDaysUsed, 2);
    assert.match(store.getState().emails[0].body, /Approved after quick chat/);
  });

  it("TC5: Routes policy exception to Quick Form and handles faculty rejection without adding leave days", async () => {
    const { store, engine } = makeTempEngine();
    const beforeDays = store.getStudent("STU-2026-027").leaveDaysUsed;
    const pausedRun = await engine.submitLeaveRequest(testCases[4].input, { forceLocal: true });

    assert.equal(pausedRun.status, "WAITING_HUMAN");
    const { task, run: rejectedRun } = engine.resolveQuickForm(pausedRun.quickFormId, {
      decision: "REJECT",
      facultyComment: "Attendance is below 75% before midterms.",
      reviewerName: "Dr. Kapoor"
    });

    assert.equal(task.status, "REJECTED");
    assert.equal(rejectedRun.outcome, "FACULTY_REJECTED");
    assert.equal(store.getStudent("STU-2026-027").leaveDaysUsed, beforeDays);
    assert.equal(store.getState().emails[0].template, "FACULTY_REJECTED");
  });

  it("TC6: Escalates sensitive bereavement request asynchronously (24h rule)", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(testCases[5].input, { forceLocal: true });

    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "ASYNC_FACULTY_ESCALATION");
    assert.equal(run.ai.isSensitive, true);
    assert.equal(store.getState().emails.length, 2);
  });

  it("Enforces 24h guardrail by auto-escalating expired Quick Forms", async () => {
    const { store, engine } = makeTempEngine();
    const pausedRun = await engine.submitLeaveRequest(testCases[3].input, { forceLocal: true });
    assert.equal(pausedRun.status, "WAITING_HUMAN");

    const future = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const escalated = engine.sweepExpiredRuns(future);

    assert.equal(escalated.length, 1);
    assert.equal(escalated[0].outcome, "TIMED_OUT_ESCALATED");
    assert.equal(store.getQuickForm(pausedRun.quickFormId).status, "EXPIRED_ESCALATED");
  });

  it("Routes unexpected errors to Terminate (Failed)", async () => {
    const { engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(
      { ...testCases[0].input, simulateError: true },
      { forceLocal: true }
    );

    assert.equal(run.status, "FAILED");
    assert.equal(run.outcome, "TERMINATED_FAILED");
    assert.equal(run.trace.at(-1).nodeId, "terminateFailed");
  });

  it("Initializes unknown students consistently with 0 prior leave days", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(
      {
        studentId: "STU-2026-999",
        studentName: "Kabir Sen",
        studentEmail: "kabir.sen@college.edu",
        startDate: "2026-12-21",
        endDate: "2026-12-22",
        leaveReason: "Attending a 2-day robotics workshop and coding contest."
      },
      { forceLocal: true }
    );

    assert.equal(run.outcome, "AUTO_APPROVE" === run.rules.routingDecision ? "AUTO_APPROVED" : run.outcome);
    assert.equal(run.outcome, "AUTO_APPROVED");
    assert.equal(run.rules.remainingLeaveAfterApproval, 8);
    assert.equal(store.getStudent("STU-2026-999").leaveDaysUsed, 2);
  });
});

describe("R2 urgentSameDay routing rules", () => {
  it("routes non-sensitive policy exception <= 5 days with urgentSameDay=false to ASYNC_FACULTY_ESCALATION", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(
      {
        studentId: "STU-2026-027",
        studentName: "Rohan Verma",
        studentEmail: "rohan.verma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-17",
        leaveReason: "Attending my cousin's wedding in another city for 4 days.",
        urgentSameDay: false
      },
      { forceLocal: true }
    );

    assert.equal(run.rules.routingDecision, "ASYNC_FACULTY_ESCALATION");
    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "ASYNC_FACULTY_ESCALATION");
    assert.match(run.rules.ruleNotes, /Same-day Quick Form not requested/i);
    assert.equal(store.getState().emails.length, 2);
  });

  it("routes urgentSameDay=true exceeding maxSameDayReviewDays (>5 days) to ASYNC_FACULTY_ESCALATION", async () => {
    const { store, engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(
      {
        studentId: "STU-2026-014",
        studentName: "Aarav Sharma",
        studentEmail: "aarav.sharma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-19",
        leaveReason: "High fever and doctor advised extended bed rest for recovery.",
        urgentSameDay: true
      },
      { forceLocal: true }
    );

    assert.equal(run.validation.daysRequested, 6);
    assert.equal(run.rules.routingDecision, "ASYNC_FACULTY_ESCALATION");
    assert.equal(run.status, "COMPLETED");
    assert.equal(run.outcome, "ASYNC_FACULTY_ESCALATION");
    assert.match(run.rules.ruleNotes, /exceeds 5-day same-day limit/i);
    assert.equal(store.getState().emails.length, 2);
  });

  it("routes non-sensitive policy exception <= maxSameDayReviewDays with urgentSameDay=true to SAME_DAY_FACULTY", async () => {
    const { engine } = makeTempEngine();
    const run = await engine.submitLeaveRequest(
      {
        studentId: "STU-2026-027",
        studentName: "Rohan Verma",
        studentEmail: "rohan.verma@college.edu",
        startDate: "2026-12-14",
        endDate: "2026-12-17",
        leaveReason: "Attending my cousin's wedding in another city for 4 days.",
        urgentSameDay: true
      },
      { forceLocal: true }
    );

    assert.equal(run.rules.routingDecision, "SAME_DAY_FACULTY");
    assert.equal(run.status, "WAITING_HUMAN");
    assert.equal(run.outcome, "PENDING_QUICK_FORM");
    assert.ok(run.quickFormId);
  });
});

describe("R4 store policy persistence & legacy backfill", () => {
  it("backfills missing policy when loading a legacy store.json and supports updatePolicy/reset", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leave-legacy-"));
    tempDirs.push(dir);
    const storePath = path.join(dir, "store.json");

    fs.writeFileSync(
      storePath,
      JSON.stringify({
        students: {
          "STU-LEGACY-1": {
            studentId: "STU-LEGACY-1",
            studentName: "Legacy Student",
            studentEmail: "legacy@college.edu",
            department: "Physics",
            attendancePct: 90,
            leaveDaysUsed: 1,
            advisorEmail: "advisor@college.edu"
          }
        },
        runs: [],
        quickForms: [],
        emails: [],
        ledger: []
      }),
      "utf8"
    );

    const store = createStore(storePath);
    const loadedPolicy = store.getPolicy();
    assert.deepEqual(loadedPolicy, LEAVE_POLICY);
    assert.deepEqual(store.getState().policy, LEAVE_POLICY);
    assert.equal(store.getStudent("STU-LEGACY-1").studentName, "Legacy Student");

    const updated = store.updatePolicy({ maxAutoApproveDays: 6, minAttendancePct: 70 });
    assert.equal(updated.maxAutoApproveDays, 6);
    assert.equal(updated.minAttendancePct, 70);
    assert.equal(updated.maxSameDayReviewDays, LEAVE_POLICY.maxSameDayReviewDays);

    const reloaded = createStore(storePath);
    assert.equal(reloaded.getPolicy().maxAutoApproveDays, 6);
    assert.equal(reloaded.getPolicy().minAttendancePct, 70);

    const resetState = reloaded.reset();
    assert.deepEqual(resetState.policy, LEAVE_POLICY);
    assert.deepEqual(reloaded.getPolicy(), LEAVE_POLICY);
  });
});

describe("R6 sendRealEmail opt-out persistence", () => {
  it("persists sendRealEmail=false across Quick Form resolution and sweepExpiredRuns", async () => {
    let liveSendCount = 0;
    const spyMailer = {
      getStatus() {
        return {
          configured: true,
          mode: "smtp",
          provider: "smtp",
          from: "leave@college.edu",
          detail: "Configured spy mailer"
        };
      },
      async sendEmail(record, opts = {}) {
        if (!opts.forceSimulated) {
          liveSendCount += 1;
          return {
            deliveryStatus: "sent",
            deliveryProvider: "smtp",
            deliveryDetail: "Sent live"
          };
        }
        return {
          deliveryStatus: "simulated",
          deliveryProvider: "local-log",
          deliveryDetail: "Forced simulated"
        };
      }
    };

    const { store, engine } = makeTempEngine({ mailer: spyMailer });

    // 1. Quick Form resolved with sendRealEmail=false
    const paused1 = await engine.submitLeaveRequest(
      {
        ...testCases[3].input,
        sendRealEmail: false
      },
      { forceLocal: true }
    );
    assert.equal(paused1.status, "WAITING_HUMAN");
    assert.equal(paused1.input.sendRealEmail, false);

    engine.resolveQuickForm(paused1.quickFormId, {
      decision: "APPROVE",
      reviewerName: "Prof. Rao",
      facultyComment: "Opt-out test"
    });

    // 2. Quick Form swept on 24h expiry with sendRealEmail=false
    const paused2 = await engine.submitLeaveRequest(
      {
        ...testCases[3].input,
        sendRealEmail: false
      },
      { forceLocal: true }
    );
    const future = new Date(Date.now() + 26 * 60 * 60 * 1000);
    const swept = engine.sweepExpiredRuns(future);
    assert.equal(swept.length, 1);

    // Allow any scheduled microtasks to settle
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(liveSendCount, 0);
    const emails = store.getState().emails;
    assert.equal(emails.length, 3);
    for (const mail of emails) {
      assert.equal(mail.deliveryStatus, "simulated");
    }
  });
});
