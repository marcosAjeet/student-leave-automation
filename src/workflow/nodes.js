import { LEAVE_POLICY } from "../config.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseStrictUtcDate(dateStr) {
  if (typeof dateStr !== "string") return null;
  const trimmed = dateStr.trim();
  if (!DATE_RE.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.toISOString().slice(0, 10) !== trimmed) return null;
  return parsed;
}

/**
 * Node 1: Validate trigger input and compute requested leave duration.
 */
export function validateLeaveInput(rawInput = {}) {
  const safeInput =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) ? rawInput : {};
  const missingFields = [];
  const requiredStrings = [
    ["studentId", "Student ID"],
    ["studentName", "Student Name"],
    ["studentEmail", "Student Email"],
    ["startDate", "Start Date (YYYY-MM-DD)"],
    ["endDate", "End Date (YYYY-MM-DD)"],
    ["leaveReason", "Reason for Leave"]
  ];

  for (const [key, label] of requiredStrings) {
    const val = safeInput[key];
    if (typeof val !== "string" || val.trim().length === 0) {
      missingFields.push(label);
    }
  }

  const normalizedEmail =
    typeof safeInput.studentEmail === "string"
      ? safeInput.studentEmail.trim().toLowerCase()
      : "";

  if (normalizedEmail.length > 0 && !EMAIL_RE.test(normalizedEmail)) {
    missingFields.push("Valid Student Email");
  }

  let daysRequested = 0;
  let dateError = null;

  const hasStart = typeof safeInput.startDate === "string" && safeInput.startDate.trim().length > 0;
  const hasEnd = typeof safeInput.endDate === "string" && safeInput.endDate.trim().length > 0;

  if (hasStart && hasEnd) {
    const start = parseStrictUtcDate(safeInput.startDate);
    const end = parseStrictUtcDate(safeInput.endDate);
    if (!start || !end) {
      dateError = "Start Date or End Date is not a valid calendar date (YYYY-MM-DD).";
      missingFields.push("Valid Calendar Dates (YYYY-MM-DD)");
    } else if (end < start) {
      dateError = "End Date cannot be earlier than Start Date.";
      missingFields.push("End Date on or after Start Date");
    } else {
      const msPerDay = 24 * 60 * 60 * 1000;
      daysRequested = Math.floor((end - start) / msPerDay) + 1;
    }
  }

  const isComplete = missingFields.length === 0 && daysRequested > 0;

  return {
    isComplete,
    missingFields,
    missingFieldsText: missingFields.join(", "),
    daysRequested,
    dateError,
    normalizedEmail,
    normalizedInput: {
      studentId: (typeof safeInput.studentId === "string" ? safeInput.studentId : "").trim().toUpperCase(),
      studentName: (typeof safeInput.studentName === "string" ? safeInput.studentName : "").trim(),
      studentEmail: normalizedEmail,
      startDate: (typeof safeInput.startDate === "string" ? safeInput.startDate : "").trim(),
      endDate: (typeof safeInput.endDate === "string" ? safeInput.endDate : "").trim(),
      leaveReason: (typeof safeInput.leaveReason === "string" ? safeInput.leaveReason : "").trim(),
      urgentSameDay: Boolean(safeInput.urgentSameDay),
      sendRealEmail: safeInput.sendRealEmail !== false
    }
  };
}

/**
 * Node 3: Lookup student profile and policy thresholds from the store.
 */
export function lookupStudentAndPolicy(store, studentId, fallbackInput = {}) {
  const existing = store.getStudent(studentId);
  const record = existing || {
    studentId,
    studentName: fallbackInput.studentName || "Student",
    studentEmail: fallbackInput.studentEmail || "",
    department: "General Studies",
    attendancePct: 85,
    leaveDaysUsed: 0,
    advisorEmail: "faculty.leave@college.edu"
  };

  const livePolicy = typeof store.getPolicy === "function" ? store.getPolicy() : { ...LEAVE_POLICY };

  return {
    studentId: record.studentId,
    department: record.department,
    attendancePct: record.attendancePct,
    leaveDaysUsed: record.leaveDaysUsed,
    advisorEmail: record.advisorEmail,
    isKnownStudent: Boolean(existing),
    policy: { ...LEAVE_POLICY, ...livePolicy }
  };
}

/**
 * Node 5: Deterministic policy check combining AI classification and college rules.
 */
export function evaluateLeaveRules({ validation, student, ai, urgentSameDay }) {
  const days = validation.daysRequested;
  const policy = student.policy;
  const projectedTotalLeave = student.leaveDaysUsed + days;
  const autoEligibleCategories = ["medical", "family", "event"];
  const ruleFailures = [];

  if (days > policy.maxAutoApproveDays) {
    ruleFailures.push(
      `Requested ${days} days exceeds auto-approval limit of ${policy.maxAutoApproveDays} days`
    );
  }
  if (student.attendancePct < policy.minAttendancePct) {
    ruleFailures.push(
      `Attendance (${student.attendancePct}%) is below the ${policy.minAttendancePct}% minimum`
    );
  }
  if (projectedTotalLeave > policy.maxSemesterLeaveDays) {
    ruleFailures.push(
      `Total semester leave (${projectedTotalLeave} days) exceeds limit of ${policy.maxSemesterLeaveDays} days`
    );
  }
  if (!autoEligibleCategories.includes(ai.category)) {
    ruleFailures.push(`Category "${ai.category}" requires human verification`);
  }

  const needsHumanJudgment = Boolean(ai.isUnclear) || Boolean(ai.isSensitive);
  const wantsQuickForm = Boolean(urgentSameDay);

  let routingDecision = "ASYNC_FACULTY_ESCALATION";
  if (!needsHumanJudgment && ruleFailures.length === 0) {
    routingDecision = "AUTO_APPROVE";
  } else if (!ai.isSensitive && wantsQuickForm && days <= policy.maxSameDayReviewDays) {
    routingDecision = "SAME_DAY_FACULTY";
  }

  const notes =
    ruleFailures.length > 0
      ? [...ruleFailures]
      : ["All automatic leave policy checks passed."];

  if (!ai.isSensitive && !wantsQuickForm && routingDecision === "ASYNC_FACULTY_ESCALATION") {
    notes.push("Same-day Quick Form not requested; escalating asynchronously.");
  } else if (!ai.isSensitive && wantsQuickForm && days > policy.maxSameDayReviewDays) {
    notes.push(
      `Same-day Quick Form requested, but ${days} days exceeds ${policy.maxSameDayReviewDays}-day same-day limit; escalating asynchronously.`
    );
  }

  return {
    routingDecision,
    projectedTotalLeave,
    remainingLeaveAfterApproval: Math.max(0, policy.maxSemesterLeaveDays - projectedTotalLeave),
    ruleFailures,
    ruleNotes: notes.join("; ")
  };
}

/**
 * Builds friendly outbound email payloads for every workflow branch.
 */
export function buildMissingDetailsEmail(rawInput, validation) {
  const safeInput = rawInput && typeof rawInput === "object" ? rawInput : {};
  const recipient = validation.normalizedEmail || "student@college.edu";
  const name = (typeof safeInput.studentName === "string" ? safeInput.studentName : "").trim() || "Student";
  return {
    to: recipient,
    recipientRole: "student",
    template: "MISSING_DETAILS",
    subject: "Action Needed: Missing Details for Your Leave Request",
    body: [
      `Hi ${name},`,
      "",
      "We received your leave request, but a few required details are missing or invalid:",
      `- Missing / invalid: ${validation.missingFieldsText}`,
      ...(validation.dateError ? [`- Date note: ${validation.dateError}`] : []),
      "",
      "Please submit a new request with all required details so we can process it right away.",
      "",
      "Best regards,",
      "Student Affairs & Attendance Desk"
    ].join("\n")
  };
}

export function buildStudentOutcomeEmail({
  outcome,
  input,
  validation,
  ai,
  rules,
  facultyComment = "",
  reviewerName = "Faculty Advisor"
}) {
  const { studentName, startDate, endDate } = input;
  const days = validation.daysRequested;

  if (outcome === "AUTO_APPROVED") {
    return {
      to: validation.normalizedEmail,
      recipientRole: "student",
      template: "AUTO_APPROVED",
      subject: `Leave Request Approved (${startDate} to ${endDate})`,
      body: [
        `Hi ${studentName},`,
        "",
        `Good news! Your ${ai.category} leave request for ${days} day(s) (${startDate} to ${endDate}) has been automatically approved.`,
        "",
        ai.studentExplanation,
        "",
        `Remaining semester leave balance: ${rules.remainingLeaveAfterApproval} day(s).`,
        "",
        "Best regards,",
        "Student Affairs & Attendance Desk"
      ].join("\n")
    };
  }

  if (outcome === "FACULTY_APPROVED") {
    return {
      to: validation.normalizedEmail,
      recipientRole: "student",
      template: "FACULTY_APPROVED",
      subject: `Leave Request Approved by Faculty (${startDate} to ${endDate})`,
      body: [
        `Hi ${studentName},`,
        "",
        `Your leave request for ${days} day(s) (${startDate} to ${endDate}) has been reviewed and approved by ${reviewerName}.`,
        "",
        ai.studentExplanation,
        ...(facultyComment ? ["", `Faculty note: "${facultyComment}"`] : []),
        "",
        `Remaining semester leave balance: ${rules.remainingLeaveAfterApproval} day(s).`,
        "",
        "Best regards,",
        "Student Affairs & Attendance Desk"
      ].join("\n")
    };
  }

  if (outcome === "FACULTY_REJECTED") {
    return {
      to: validation.normalizedEmail,
      recipientRole: "student",
      template: "FACULTY_REJECTED",
      subject: `Update on Your Leave Request (${startDate} to ${endDate})`,
      body: [
        `Hi ${studentName},`,
        "",
        `After careful review, your leave request for ${days} day(s) (${startDate} to ${endDate}) could not be approved by ${reviewerName}.`,
        ...(facultyComment ? ["", `Reason / feedback: "${facultyComment}"`] : []),
        "",
        "If you have additional supporting documents or questions, please meet your department advisor during office hours.",
        "",
        "Best regards,",
        "Student Affairs & Attendance Desk"
      ].join("\n")
    };
  }

  return {
    to: validation.normalizedEmail,
    recipientRole: "student",
    template: "ASYNC_ESCALATED",
    subject: `Leave Request Forwarded to Your Advisor (${startDate} to ${endDate})`,
    body: [
      `Hi ${studentName},`,
      "",
      `Thank you for submitting your leave request for ${days} day(s) (${startDate} to ${endDate}).`,
      "",
      ai.studentExplanation,
      "",
      "Because this review may take more than 24 hours, your case has been sent directly to your faculty advisor and this automated run has closed cleanly. You will hear back from your advisor directly.",
      "",
      "Best regards,",
      "Student Affairs & Attendance Desk"
    ].join("\n")
  };
}

export function buildFacultyEscalationEmail({ input, validation, student, ai, rules, reasonLabel }) {
  return {
    to: student.advisorEmail,
    recipientRole: "faculty",
    template: "FACULTY_ESCALATION",
    subject: `[Faculty Review Needed] ${input.studentName} (${input.studentId}) — ${validation.daysRequested} day(s)`,
    body: [
      `Hello Advisor (${student.department}),`,
      "",
      `A student leave request requires your decision (${reasonLabel}):`,
      `- Student: ${input.studentName} (${input.studentId})`,
      `- Dates: ${input.startDate} to ${input.endDate} (${validation.daysRequested} day(s))`,
      `- Attendance: ${student.attendancePct}% | Leave Used This Semester: ${student.leaveDaysUsed} day(s)`,
      `- AI Category: ${ai.category} (Unclear: ${ai.isUnclear}, Sensitive: ${ai.isSensitive})`,
      `- AI Summary: ${ai.facultySummary}`,
      `- Rule Notes: ${rules.ruleNotes}`,
      "",
      "Per the 24-hour workflow rule, this case has been handed off to you asynchronously.",
      "",
      "Student Affairs Automation"
    ].join("\n")
  };
}
