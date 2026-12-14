import crypto from "node:crypto";
import { analyzeLeaveRequest } from "../agent.js";
import { LEAVE_POLICY } from "../config.js";
import { createMailer } from "../mailer.js";
import {
  buildFacultyEscalationEmail,
  buildMissingDetailsEmail,
  buildStudentOutcomeEmail,
  evaluateLeaveRules,
  lookupStudentAndPolicy,
  validateLeaveInput
} from "./nodes.js";

function makeStep(nodeId, nodeType, title, whyChosen, status, startedAt, output, input = undefined) {
  return {
    nodeId,
    nodeType,
    title,
    whyChosen,
    status,
    durationMs: Math.max(1, Date.now() - startedAt),
    input,
    output
  };
}

/**
 * Orchestrates the Student Leave Request workflow with step-by-step tracing,
 * same-day Quick Form human-in-the-loop pauses, 24-hour expiry enforcement,
 * and an explicit error-handling path ending in Terminate (Failed).
 */
export function createWorkflowEngine({ store, analyzer = analyzeLeaveRequest, mailer, config } = {}) {
  const activeMailer = mailer || createMailer(config ? { config } : {});

  async function addAndSendEmail(runId, emailPayload, { studentId = "", studentName = "", category = "n/a", forceSimulated = false } = {}) {
    const saved = store.addEmail({
      runId,
      studentId,
      studentName,
      category,
      deliveryStatus: forceSimulated ? "simulated" : "queued",
      ...emailPayload
    });
    const delivery = await activeMailer.sendEmail(saved, { forceSimulated });
    const updated = store.updateEmail(saved.emailId, delivery);
    return updated || { ...saved, ...delivery };
  }

  function addAndDispatchEmailSync(runId, emailPayload, { studentId = "", studentName = "", category = "n/a", sendRealEmail = true } = {}) {
    const status = activeMailer.getStatus();
    const shouldSendLive = sendRealEmail !== false && status.configured && status.provider !== "local-log";
    const initialDelivery = shouldSendLive
      ? {
          deliveryStatus: "queued",
          deliveryProvider: status.provider,
          deliveryDetail: "Queued for background delivery"
        }
      : {
          deliveryStatus: "simulated",
          deliveryProvider: "local-log",
          deliveryDetail:
            sendRealEmail === false
              ? "Simulated for this run (sendRealEmail=false)"
              : status.detail
        };

    const saved = store.addEmail({
      runId,
      studentId,
      studentName,
      category,
      ...initialDelivery,
      ...emailPayload
    });

    if (shouldSendLive) {
      Promise.resolve()
        .then(() => activeMailer.sendEmail(saved))
        .then((res) => store.updateEmail(saved.emailId, res))
        .catch((err) =>
          store.updateEmail(saved.emailId, {
            deliveryStatus: "failed",
            deliveryDetail: err?.message || "Email dispatch error"
          })
        );
    }

    return saved;
  }

  async function submitLeaveRequest(rawInput = {}, options = {}) {
    const runId = `run_${crypto.randomBytes(4).toString("hex")}`;
    const createdAt = new Date().toISOString();
    const livePolicy = typeof store.getPolicy === "function" ? store.getPolicy() : LEAVE_POLICY;
    const maxRunHours = Number(livePolicy.maxRunDurationHours || LEAVE_POLICY.maxRunDurationHours);
    const expiresAt = new Date(Date.now() + maxRunHours * 60 * 60 * 1000).toISOString();

    const trace = [];
    const triggerStart = Date.now();
    trace.push(
      makeStep(
        "trigger",
        "Manual / Form Trigger",
        "Receive Leave Request",
        "Starts the workflow run immediately when a student submits a request.",
        "SUCCESS",
        triggerStart,
        { receivedAt: createdAt },
        rawInput
      )
    );

    // 1. Input Validation & Days Calculation
    const valStart = Date.now();
    const validation = validateLeaveInput(rawInput);
    trace.push(
      makeStep(
        "validateInput",
        "Script Node",
        "Validate Input & Calculate Days",
        "Runs deterministic checks before calling the AI Agent so incomplete requests don't waste AI credits.",
        "SUCCESS",
        valStart,
        {
          isComplete: validation.isComplete,
          missingFields: validation.missingFields,
          daysRequested: validation.daysRequested,
          dateError: validation.dateError
        }
      )
    );

    // 2. Decision Node: All Required Details Present?
    const decStart = Date.now();
    trace.push(
      makeStep(
        "checkDetails",
        "Decision Node",
        "All Required Details Present?",
        "Binary yes/no check belongs in a Decision node rather than an AI prompt.",
        "SUCCESS",
        decStart,
        { branch: validation.isComplete ? "True -> Lookup Student" : "False -> Ask Student & End" }
      )
    );

    if (!validation.isComplete) {
      const msgStart = Date.now();
      const missingMail = await addAndSendEmail(
        runId,
        buildMissingDetailsEmail(rawInput, validation),
        {
          studentId: validation.normalizedInput.studentId,
          studentName: validation.normalizedInput.studentName,
          category: "n/a",
          forceSimulated: !validation.normalizedInput.sendRealEmail
        }
      );
      trace.push(
        makeStep(
          "askMissingDetails",
          "Email Connector",
          "Ask Student for Missing Details",
          "Sends a polite message listing exact missing fields.",
          "SUCCESS",
          msgStart,
          {
            emailId: missingMail.emailId,
            to: missingMail.to,
            subject: missingMail.subject,
            deliveryStatus: missingMail.deliveryStatus
          }
        )
      );

      const endStart = Date.now();
      trace.push(
        makeStep(
          "endMissing",
          "End Node",
          "End Run (24h Rule)",
          "Ends the run instead of waiting days for the student; resubmission starts a fresh run.",
          "SUCCESS",
          endStart,
          { outcome: "MISSING_DETAILS_REQUESTED" }
        )
      );

      const run = {
        runId,
        status: "COMPLETED",
        outcome: "MISSING_DETAILS_REQUESTED",
        createdAt,
        completedAt: new Date().toISOString(),
        expiresAt,
        input: rawInput,
        validation,
        student: null,
        ai: null,
        rules: null,
        quickFormId: null,
        trace
      };
      return store.saveRun(run);
    }

    // Protected execution region with Error Path -> Terminate (Failed)
    try {
      if (rawInput.simulateError || options.simulateError) {
        throw new Error("Simulated College ERP / AI service outage during execution.");
      }

      // 3. Student & Policy Lookup
      const lookupStart = Date.now();
      const student = lookupStudentAndPolicy(
        store,
        validation.normalizedInput.studentId,
        validation.normalizedInput
      );
      trace.push(
        makeStep(
          "lookupStudent",
          "Script Node (Sample ERP)",
          "Lookup Student & Leave Policy",
          "Fetches student attendance, leave balance, and college limits from the persistent store.",
          "SUCCESS",
          lookupStart,
          student
        )
      );

      // 4. AI Agent Node: Analyze Leave Request
      const aiStart = Date.now();
      const ai = await analyzer(
        {
          studentName: validation.normalizedInput.studentName,
          leaveReason: validation.normalizedInput.leaveReason,
          daysRequested: validation.daysRequested,
          attendancePct: student.attendancePct,
          leaveDaysUsed: student.leaveDaysUsed
        },
        config ? { config, ...options } : options
      );
      trace.push(
        makeStep(
          "analyzeLeaveAgent",
          "AI Agent Node",
          "Analyze Leave Request",
          "Uses language understanding to classify the reason, detect sensitive/unclear text, and craft a friendly explanation.",
          "SUCCESS",
          aiStart,
          ai
        )
      );

      // 5. Deterministic Leave Rule Evaluator
      const ruleStart = Date.now();
      const rules = evaluateLeaveRules({
        validation,
        student,
        ai,
        urgentSameDay: validation.normalizedInput.urgentSameDay
      });
      trace.push(
        makeStep(
          "evaluateRules",
          "Script Node",
          "Evaluate Leave Rules",
          `Deterministic math (days <= ${student.policy.maxAutoApproveDays}, attendance >= ${student.policy.minAttendancePct}%, semester limit <= ${student.policy.maxSemesterLeaveDays}) stays in code, not in the LLM.`,
          "SUCCESS",
          ruleStart,
          rules
        )
      );

      // 6. Switch Node: Route by Decision
      const switchStart = Date.now();
      trace.push(
        makeStep(
          "routeSwitch",
          "Switch Node",
          "Route Request (3 Paths)",
          "Switch routes cleanly across Auto-Approve, Same-Day Quick Form, and >24h Async Escalation.",
          "SUCCESS",
          switchStart,
          { selectedBranch: rules.routingDecision }
        )
      );

      if (rules.routingDecision === "AUTO_APPROVE") {
        const ledgerStart = Date.now();
        const { entry } = store.recordApprovedLeave({
          runId,
          studentId: student.studentId,
          studentName: validation.normalizedInput.studentName,
          department: student.department,
          startDate: validation.normalizedInput.startDate,
          endDate: validation.normalizedInput.endDate,
          daysRequested: validation.daysRequested,
          category: ai.category,
          approvedBy: "Auto-Approved by Policy"
        });
        trace.push(
          makeStep(
            "updateLedger",
            "Data / Ledger Update",
            "Record Approved Leave",
            "Updates the student's semester leave balance in the persistent ledger.",
            "SUCCESS",
            ledgerStart,
            entry
          )
        );

        const mailStart = Date.now();
        const approvalMail = await addAndSendEmail(
          runId,
          buildStudentOutcomeEmail({
            outcome: "AUTO_APPROVED",
            input: validation.normalizedInput,
            validation,
            ai,
            rules
          }),
          {
            studentId: student.studentId,
            studentName: validation.normalizedInput.studentName,
            category: ai.category,
            forceSimulated: !validation.normalizedInput.sendRealEmail
          }
        );
        trace.push(
          makeStep(
            "sendApprovalEmail",
            "Email Connector",
            "Send Friendly Approval Email",
            "Informs the student immediately with a warm, clear explanation and remaining leave balance.",
            "SUCCESS",
            mailStart,
            {
              emailId: approvalMail.emailId,
              to: approvalMail.to,
              subject: approvalMail.subject,
              deliveryStatus: approvalMail.deliveryStatus
            }
          )
        );

        trace.push(
          makeStep(
            "endAutoApproved",
            "End Node",
            "End Run (Completed)",
            "All required actions finished in seconds.",
            "SUCCESS",
            Date.now(),
            { outcome: "AUTO_APPROVED" }
          )
        );

        return store.saveRun({
          runId,
          status: "COMPLETED",
          outcome: "AUTO_APPROVED",
          createdAt,
          completedAt: new Date().toISOString(),
          expiresAt,
          input: validation.normalizedInput,
          validation,
          student,
          ai,
          rules,
          quickFormId: null,
          trace
        });
      }

      if (rules.routingDecision === "SAME_DAY_FACULTY") {
        const taskId = `qf_${crypto.randomBytes(4).toString("hex")}`;
        const qfStart = Date.now();
        const quickForm = store.saveQuickForm({
          taskId,
          runId,
          status: "PENDING",
          createdAt,
          expiresAt,
          assignedTo: student.advisorEmail,
          studentId: student.studentId,
          studentName: validation.normalizedInput.studentName,
          studentEmail: validation.normalizedEmail,
          department: student.department,
          startDate: validation.normalizedInput.startDate,
          endDate: validation.normalizedInput.endDate,
          daysRequested: validation.daysRequested,
          leaveReason: validation.normalizedInput.leaveReason,
          attendancePct: student.attendancePct,
          leaveDaysUsed: student.leaveDaysUsed,
          category: ai.category,
          isUnclear: ai.isUnclear,
          isSensitive: ai.isSensitive,
          aiSummary: ai.facultySummary,
          ruleNotes: rules.ruleNotes,
          decision: null,
          facultyComment: "",
          reviewerName: null,
          resolvedAt: null
        });

        trace.push(
          makeStep(
            "facultyQuickForm",
            "Human Task (Quick Form)",
            "Faculty Same-Day Quick Form",
            "Pauses the run for same-day faculty approval/rejection (auto-escalates before 24h if unanswered).",
            "WAITING",
            qfStart,
            { taskId, assignedTo: student.advisorEmail, expiresAt }
          )
        );

        return store.saveRun({
          runId,
          status: "WAITING_HUMAN",
          outcome: "PENDING_QUICK_FORM",
          createdAt,
          completedAt: null,
          expiresAt,
          input: validation.normalizedInput,
          validation,
          student,
          ai,
          rules,
          quickFormId: quickForm.taskId,
          trace
        });
      }

      // Default Branch: ASYNC_FACULTY_ESCALATION (>24h rule)
      const facMailStart = Date.now();
      const reasonLabel = ai.isSensitive
        ? "Sensitive request requiring confidential review"
        : validation.daysRequested > student.policy.maxSameDayReviewDays
          ? `Extended leave (>${student.policy.maxSameDayReviewDays} days) may take >24 hours`
          : "Same-day Quick Form not requested; asynchronous advisor review";
      const facultyMail = await addAndSendEmail(
        runId,
        buildFacultyEscalationEmail({
          input: validation.normalizedInput,
          validation,
          student,
          ai,
          rules,
          reasonLabel
        }),
        {
          studentId: student.studentId,
          studentName: validation.normalizedInput.studentName,
          category: ai.category,
          forceSimulated: !validation.normalizedInput.sendRealEmail
        }
      );
      trace.push(
        makeStep(
          "emailFacultyAsync",
          "Email Connector",
          "Send Case to Faculty Advisor",
          "Hands off sensitive or multi-day cases asynchronously so the workflow never blocks past 24 hours.",
          "SUCCESS",
          facMailStart,
          {
            emailId: facultyMail.emailId,
            to: facultyMail.to,
            subject: facultyMail.subject,
            deliveryStatus: facultyMail.deliveryStatus
          }
        )
      );

      const stuMailStart = Date.now();
      const studentMail = await addAndSendEmail(
        runId,
        buildStudentOutcomeEmail({
          outcome: "ASYNC_ESCALATED",
          input: validation.normalizedInput,
          validation,
          ai,
          rules
        }),
        {
          studentId: student.studentId,
          studentName: validation.normalizedInput.studentName,
          category: ai.category,
          forceSimulated: !validation.normalizedInput.sendRealEmail
        }
      );
      trace.push(
        makeStep(
          "emailStudentEscalated",
          "Email Connector",
          "Inform Student of Advisor Review",
          "Sends a respectful status update explaining the next step.",
          "SUCCESS",
          stuMailStart,
          {
            emailId: studentMail.emailId,
            to: studentMail.to,
            subject: studentMail.subject,
            deliveryStatus: studentMail.deliveryStatus
          }
        )
      );

      trace.push(
        makeStep(
          "endAsync",
          "End Node",
          "End Run (24h Rule)",
          "Run closes cleanly right after escalation.",
          "SUCCESS",
          Date.now(),
          { outcome: "ASYNC_FACULTY_ESCALATION" }
        )
      );

      return store.saveRun({
        runId,
        status: "COMPLETED",
        outcome: "ASYNC_FACULTY_ESCALATION",
        createdAt,
        completedAt: new Date().toISOString(),
        expiresAt,
        input: validation.normalizedInput,
        validation,
        student,
        ai,
        rules,
        quickFormId: null,
        trace
      });
    } catch (err) {
      trace.push(
        makeStep(
          "terminateFailed",
          "Terminate Node (Failed)",
          "Terminate Workflow (Failed)",
          "Error path catches unexpected lookup/agent failures and halts the run with Failed status.",
          "FAILED",
          Date.now(),
          { error: err.message }
        )
      );

      return store.saveRun({
        runId,
        status: "FAILED",
        outcome: "TERMINATED_FAILED",
        error: err.message,
        createdAt,
        completedAt: new Date().toISOString(),
        expiresAt,
        input: validation.normalizedInput,
        validation,
        student: null,
        ai: null,
        rules: null,
        quickFormId: null,
        trace
      });
    }
  }

  /**
   * Resumes a paused workflow run when faculty submits a Quick Form decision.
   */
  function resolveQuickForm(taskId, { decision, facultyComment = "", reviewerName = "Faculty Advisor" }) {
    const task = store.getQuickForm(taskId);
    if (!task) {
      const error = new Error(`Quick Form task "${taskId}" not found.`);
      error.statusCode = 404;
      throw error;
    }
    if (task.status !== "PENDING") {
      const error = new Error(`Quick Form task "${taskId}" is already ${task.status}.`);
      error.statusCode = 409;
      throw error;
    }

    const normalizedDecision = (decision || "").trim().toUpperCase();
    if (normalizedDecision !== "APPROVE" && normalizedDecision !== "REJECT") {
      const error = new Error('Quick Form decision must be "APPROVE" or "REJECT".');
      error.statusCode = 400;
      throw error;
    }

    const run = store.getRun(task.runId);
    if (!run) {
      const error = new Error(`Associated run "${task.runId}" not found.`);
      error.statusCode = 404;
      throw error;
    }

    const resolvedAt = new Date().toISOString();
    const trimmedComment = (facultyComment || "").trim();
    const cleanReviewer = (reviewerName || "").trim() || "Faculty Advisor";

    const updatedTask = store.saveQuickForm({
      ...task,
      status: normalizedDecision === "APPROVE" ? "APPROVED" : "REJECTED",
      decision: normalizedDecision,
      facultyComment: trimmedComment,
      reviewerName: cleanReviewer,
      resolvedAt
    });

    // Update the WAITING Quick Form step to SUCCESS
    const trace = run.trace.map((step) =>
      step.nodeId === "facultyQuickForm"
        ? {
            ...step,
            status: "SUCCESS",
            output: {
              ...step.output,
              decision: normalizedDecision,
              reviewerName: cleanReviewer,
              facultyComment: trimmedComment,
              resolvedAt
            }
          }
        : step
    );

    trace.push(
      makeStep(
        "facultyDecisionCheck",
        "Decision Node",
        "Faculty Approved?",
        "Routes the resumed workflow based on the Quick Form outcome.",
        "SUCCESS",
        Date.now(),
        { approved: normalizedDecision === "APPROVE" }
      )
    );

    let outcome = "FACULTY_REJECTED";
    if (normalizedDecision === "APPROVE") {
      outcome = "FACULTY_APPROVED";
      const { entry } = store.recordApprovedLeave({
        runId: run.runId,
        studentId: run.student.studentId,
        studentName: run.input.studentName,
        department: run.student.department,
        startDate: run.input.startDate,
        endDate: run.input.endDate,
        daysRequested: run.validation.daysRequested,
        category: run.ai.category,
        approvedBy: cleanReviewer
      });
      trace.push(
        makeStep(
          "updateLedgerFaculty",
          "Data / Ledger Update",
          "Record Approved Leave",
          "Updates the student's semester leave balance after faculty approval.",
          "SUCCESS",
          Date.now(),
          entry
        )
      );
    }

    const sendRealEmail =
      run.input?.sendRealEmail !== false &&
      run.validation?.normalizedInput?.sendRealEmail !== false;

    const mail = addAndDispatchEmailSync(
      run.runId,
      buildStudentOutcomeEmail({
        outcome,
        input: run.input,
        validation: run.validation,
        ai: run.ai,
        rules: run.rules,
        facultyComment: trimmedComment,
        reviewerName: cleanReviewer
      }),
      {
        studentId: run.student?.studentId || run.input?.studentId || "",
        studentName: run.input?.studentName || "",
        category: run.ai?.category || "n/a",
        sendRealEmail
      }
    );

    trace.push(
      makeStep(
        "sendFacultyOutcomeEmail",
        "Email Connector",
        outcome === "FACULTY_APPROVED"
          ? "Send Faculty Approval Email"
          : "Send Friendly Rejection Email",
        "Delivers a clear, respectful decision message to the student.",
        "SUCCESS",
        Date.now(),
        {
          emailId: mail.emailId,
          to: mail.to,
          subject: mail.subject,
          deliveryStatus: mail.deliveryStatus
        }
      )
    );

    trace.push(
      makeStep(
        "endQuickForm",
        "End Node",
        "End Run (Completed)",
        "Same-day Quick Form workflow completed within the 24-hour window.",
        "SUCCESS",
        Date.now(),
        { outcome }
      )
    );

    const updatedRun = store.saveRun({
      ...run,
      status: "COMPLETED",
      outcome,
      completedAt: resolvedAt,
      trace
    });

    return { task: updatedTask, run: updatedRun };
  }

  /**
   * Enforces the 24-hour run rule: any WAITING_HUMAN run past its 24h deadline
   * is automatically handed off via async email and closed cleanly.
   */
  function sweepExpiredRuns(now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const state = store.getState();
    const escalated = [];

    for (const run of state.runs) {
      if (run.status !== "WAITING_HUMAN") continue;
      if (new Date(run.expiresAt).getTime() > nowMs) continue;

      const task = run.quickFormId ? store.getQuickForm(run.quickFormId) : null;
      if (task && task.status === "PENDING") {
        store.saveQuickForm({
          ...task,
          status: "EXPIRED_ESCALATED",
          resolvedAt: new Date(nowMs).toISOString()
        });
      }

      const sendRealEmail =
        run.input?.sendRealEmail !== false &&
        run.validation?.normalizedInput?.sendRealEmail !== false;
      const emailMeta = {
        studentId: run.student?.studentId || run.input?.studentId || "",
        studentName: run.input?.studentName || "",
        category: run.ai?.category || "n/a",
        sendRealEmail
      };

      const facultyMail = addAndDispatchEmailSync(
        run.runId,
        buildFacultyEscalationEmail({
          input: run.input,
          validation: run.validation,
          student: run.student,
          ai: run.ai,
          rules: run.rules,
          reasonLabel: "Same-day Quick Form reached 24-hour workflow limit"
        }),
        emailMeta
      );

      const studentMail = addAndDispatchEmailSync(
        run.runId,
        buildStudentOutcomeEmail({
          outcome: "ASYNC_ESCALATED",
          input: run.input,
          validation: run.validation,
          ai: run.ai,
          rules: run.rules
        }),
        emailMeta
      );

      const trace = run.trace.map((step) =>
        step.nodeId === "facultyQuickForm"
          ? { ...step, status: "TIMED_OUT", output: { ...step.output, escalatedAt: new Date(nowMs).toISOString() } }
          : step
      );
      trace.push(
        makeStep(
          "timeoutEscalate",
          "24h Guardrail",
          "Auto-Escalate at 24h Limit",
          "Prevents any run from exceeding the 24-hour maximum by handing off to advisor email and closing.",
          "SUCCESS",
          Date.now(),
          { facultyEmailId: facultyMail.emailId, studentEmailId: studentMail.emailId }
        )
      );

      const closedRun = store.saveRun({
        ...run,
        status: "COMPLETED",
        outcome: "TIMED_OUT_ESCALATED",
        completedAt: new Date(nowMs).toISOString(),
        trace
      });
      escalated.push(closedRun);
    }

    return escalated;
  }

  return {
    submitLeaveRequest,
    resolveQuickForm,
    sweepExpiredRuns
  };
}
