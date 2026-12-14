import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LEAVE_POLICY, ROOT_DIR } from "./config.js";

export const DEFAULT_STUDENTS = {
  "STU-2026-014": {
    studentId: "STU-2026-014",
    studentName: "Aarav Sharma",
    studentEmail: "aarav.sharma@college.edu",
    department: "Computer Science",
    attendancePct: 88,
    leaveDaysUsed: 2,
    advisorEmail: "advisor.cs@college.edu"
  },
  "STU-2026-027": {
    studentId: "STU-2026-027",
    studentName: "Rohan Verma",
    studentEmail: "rohan.verma@college.edu",
    department: "Electronics",
    attendancePct: 71,
    leaveDaysUsed: 4,
    advisorEmail: "advisor.ece@college.edu"
  },
  "STU-2026-033": {
    studentId: "STU-2026-033",
    studentName: "Meera Krishnan",
    studentEmail: "meera.krishnan@college.edu",
    department: "Mechanical",
    attendancePct: 92,
    leaveDaysUsed: 8,
    advisorEmail: "advisor.mech@college.edu"
  },
  "STU-2026-041": {
    studentId: "STU-2026-041",
    studentName: "Priya Nair",
    studentEmail: "priya.nair@college.edu",
    department: "Information Technology",
    attendancePct: 82,
    leaveDaysUsed: 1,
    advisorEmail: "advisor.it@college.edu"
  }
};

function createInitialState() {
  return {
    students: structuredClone(DEFAULT_STUDENTS),
    runs: [],
    quickForms: [],
    emails: [],
    ledger: [],
    policy: { ...LEAVE_POLICY }
  };
}

/**
 * Creates a file-backed JSON store for students, workflow runs, faculty Quick Forms,
 * outbound emails, approved leave ledger entries, and live leave policy thresholds.
 */
export function createStore(storeFilePath = path.join(ROOT_DIR, "data", "store.json")) {
  const dir = path.dirname(storeFilePath);

  function ensureLoaded() {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(storeFilePath)) {
      const initial = createInitialState();
      saveState(initial);
      return initial;
    }
    const raw = fs.readFileSync(storeFilePath, "utf8");
    const parsed = JSON.parse(raw);
    const parsedPolicy =
      parsed.policy && typeof parsed.policy === "object" && !Array.isArray(parsed.policy)
        ? parsed.policy
        : {};
    return {
      students: parsed.students || structuredClone(DEFAULT_STUDENTS),
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      quickForms: Array.isArray(parsed.quickForms) ? parsed.quickForms : [],
      emails: Array.isArray(parsed.emails) ? parsed.emails : [],
      ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
      policy: { ...LEAVE_POLICY, ...parsedPolicy }
    };
  }

  function saveState(state) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tempPath = `${storeFilePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tempPath, storeFilePath);
  }

  return {
    getState() {
      return ensureLoaded();
    },

    reset() {
      const fresh = createInitialState();
      saveState(fresh);
      return fresh;
    },

    getPolicy() {
      const state = ensureLoaded();
      return { ...LEAVE_POLICY, ...(state.policy || {}) };
    },

    updatePolicy(patch = {}) {
      const state = ensureLoaded();
      state.policy = { ...LEAVE_POLICY, ...(state.policy || {}), ...patch };
      saveState(state);
      return { ...state.policy };
    },

    getStudent(studentId) {
      const state = ensureLoaded();
      const key = (studentId || "").trim().toUpperCase();
      return state.students[key] || null;
    },

    upsertStudent(student) {
      const state = ensureLoaded();
      const key = student.studentId.trim().toUpperCase();
      state.students[key] = { ...student, studentId: key };
      saveState(state);
      return state.students[key];
    },

    saveRun(run) {
      const state = ensureLoaded();
      const idx = state.runs.findIndex((r) => r.runId === run.runId);
      if (idx >= 0) {
        state.runs[idx] = run;
      } else {
        state.runs.unshift(run);
      }
      saveState(state);
      return run;
    },

    getRun(runId) {
      const state = ensureLoaded();
      return state.runs.find((r) => r.runId === runId) || null;
    },

    saveQuickForm(task) {
      const state = ensureLoaded();
      const idx = state.quickForms.findIndex((t) => t.taskId === task.taskId);
      if (idx >= 0) {
        state.quickForms[idx] = task;
      } else {
        state.quickForms.unshift(task);
      }
      saveState(state);
      return task;
    },

    getQuickForm(taskId) {
      const state = ensureLoaded();
      return state.quickForms.find((t) => t.taskId === taskId) || null;
    },

    addEmail(email) {
      const state = ensureLoaded();
      const record = {
        emailId: `mail_${crypto.randomBytes(4).toString("hex")}`,
        sentAt: new Date().toISOString(),
        ...email
      };
      state.emails.unshift(record);
      saveState(state);
      return record;
    },

    updateEmail(emailId, patch = {}) {
      if (!emailId || !fs.existsSync(dir) || !fs.existsSync(storeFilePath)) {
        return null;
      }
      try {
        const state = ensureLoaded();
        const idx = state.emails.findIndex((e) => e.emailId === emailId);
        if (idx < 0) return null;
        state.emails[idx] = { ...state.emails[idx], ...patch };
        saveState(state);
        return state.emails[idx];
      } catch {
        return null;
      }
    },

    recordApprovedLeave({ studentId, studentName, department, startDate, endDate, daysRequested, category, approvedBy, runId }) {
      const state = ensureLoaded();
      const key = studentId.trim().toUpperCase();
      if (!state.students[key]) {
        state.students[key] = {
          studentId: key,
          studentName,
          studentEmail: "",
          department: department || "General Studies",
          attendancePct: 85,
          leaveDaysUsed: 0,
          advisorEmail: "faculty.leave@college.edu"
        };
      }
      state.students[key].leaveDaysUsed += daysRequested;

      const entry = {
        ledgerId: `ldg_${crypto.randomBytes(4).toString("hex")}`,
        runId,
        studentId: key,
        studentName,
        department: department || state.students[key].department,
        startDate,
        endDate,
        daysRequested,
        category,
        approvedBy,
        totalUsedAfter: state.students[key].leaveDaysUsed,
        recordedAt: new Date().toISOString()
      };
      state.ledger.unshift(entry);
      saveState(state);
      return { student: state.students[key], entry };
    }
  };
}
