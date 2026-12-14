import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeErrorMessage, testLlmConnection } from "./src/agent.js";
import { getConfig, LEAVE_POLICY, ROOT_DIR } from "./src/config.js";
import { createMailer } from "./src/mailer.js";
import { createStore } from "./src/store.js";
import { createWorkflowEngine } from "./src/workflow/engine.js";

const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const TEST_CASES_PATH = path.join(ROOT_DIR, "test-cases.json");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const POLICY_LIMITS = {
  maxAutoApproveDays: { min: 1, max: 30 },
  maxSameDayReviewDays: { min: 1, max: 30 },
  minAttendancePct: { min: 0, max: 100 },
  maxSemesterLeaveDays: { min: 1, max: 90 },
  maxRunDurationHours: { min: 1, max: 168 }
};

const LEDGER_CSV_HEADERS = [
  "ledgerId",
  "runId",
  "studentId",
  "studentName",
  "department",
  "startDate",
  "endDate",
  "daysRequested",
  "category",
  "approvedBy",
  "totalUsedAfter",
  "recordedAt"
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error("Request body too large.");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error("Invalid JSON request body.");
    err.statusCode = 400;
    throw err;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseStrictFiniteNumber(raw, min, max, fieldName) {
  if (raw === null || typeof raw === "boolean" || typeof raw === "object") {
    return { error: `${fieldName} must be a finite number between ${min} and ${max}.` };
  }
  if (typeof raw === "string" && raw.trim().length === 0) {
    return { error: `${fieldName} must be a finite number between ${min} and ${max}.` };
  }
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(num) || num < min || num > max) {
    return {
      error:
        max === Number.MAX_SAFE_INTEGER
          ? `${fieldName} must be a finite number >= ${min}.`
          : `${fieldName} must be a finite number between ${min} and ${max}.`
    };
  }
  return { value: num };
}

function loadTestCases() {
  if (!fs.existsSync(TEST_CASES_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(TEST_CASES_PATH, "utf8"));
    return Array.isArray(parsed.testCases) ? parsed.testCases : [];
  } catch {
    return [];
  }
}

function getActiveAiProvider(config) {
  if (config.geminiApiKey) return `gemini:${config.geminiModel}`;
  if (config.openaiApiKey) return `openai:${config.openaiModel}`;
  return "local-nlp (offline)";
}

function getStorePolicy(store) {
  return typeof store.getPolicy === "function" ? store.getPolicy() : { ...LEAVE_POLICY };
}

function enrichEmails(emails, runs) {
  const runsById = new Map((runs || []).map((r) => [r.runId, r]));
  return (emails || []).map((mail) => {
    const run = mail.runId ? runsById.get(mail.runId) : null;
    return {
      ...mail,
      studentId:
        mail.studentId ||
        run?.student?.studentId ||
        run?.input?.studentId ||
        run?.validation?.normalizedInput?.studentId ||
        "",
      studentName:
        mail.studentName ||
        run?.input?.studentName ||
        run?.validation?.normalizedInput?.studentName ||
        "",
      category: mail.category || run?.ai?.category || "n/a",
      deliveryStatus: mail.deliveryStatus || "simulated"
    };
  });
}

function formatCsvCell(value) {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n\t]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildLedgerCsv(ledger) {
  const rows = [LEDGER_CSV_HEADERS.map(formatCsvCell).join(",")];
  for (const entry of ledger || []) {
    rows.push(LEDGER_CSV_HEADERS.map((col) => formatCsvCell(entry?.[col])).join(","));
  }
  return rows.join("\r\n");
}

/**
 * Creates the HTTP application server without binding a port yet.
 */
export function createAppServer({ store = createStore(), analyzer, mailer, config } = {}) {
  const resolvedConfig = config || getConfig();
  const resolvedMailer = mailer || createMailer({ config: resolvedConfig });
  const engine = createWorkflowEngine({
    store,
    analyzer,
    mailer: resolvedMailer,
    config: resolvedConfig
  });

  return http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;

    try {
      // API Routes
      if (pathname === "/api/health" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true,
          aiProvider: getActiveAiProvider(resolvedConfig),
          emailStatus: resolvedMailer.getStatus(),
          policy: getStorePolicy(store)
        });
      }

      if (pathname === "/api/state" && req.method === "GET") {
        engine.sweepExpiredRuns();
        const state = store.getState();
        return sendJson(res, 200, {
          ...state,
          emails: enrichEmails(state.emails, state.runs),
          policy: getStorePolicy(store),
          aiProvider: getActiveAiProvider(resolvedConfig),
          emailStatus: resolvedMailer.getStatus(),
          testCases: loadTestCases()
        });
      }

      if (pathname === "/api/test-cases" && req.method === "GET") {
        return sendJson(res, 200, { testCases: loadTestCases() });
      }

      if (pathname === "/api/policy" && req.method === "GET") {
        return sendJson(res, 200, { policy: getStorePolicy(store) });
      }

      if (pathname === "/api/policy" && (req.method === "PATCH" || req.method === "PUT")) {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          return sendJson(res, 400, { error: "Policy payload must be a JSON object." });
        }

        const validatedPatch = {};
        for (const [key, bounds] of Object.entries(POLICY_LIMITS)) {
          if (Object.prototype.hasOwnProperty.call(body, key)) {
            const parsed = parseStrictFiniteNumber(body[key], bounds.min, bounds.max, key);
            if (parsed.error) {
              return sendJson(res, 400, { error: parsed.error });
            }
            validatedPatch[key] = parsed.value;
          }
        }

        if (Object.keys(validatedPatch).length === 0) {
          return sendJson(res, 400, {
            error: "Provide at least one valid policy field (maxAutoApproveDays, maxSameDayReviewDays, minAttendancePct, maxSemesterLeaveDays, maxRunDurationHours)."
          });
        }

        const policy = store.updatePolicy(validatedPatch);
        return sendJson(res, 200, { policy });
      }

      if (pathname === "/api/runs" && req.method === "GET") {
        const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
        const statusFilter = (reqUrl.searchParams.get("status") || "").trim().toUpperCase();
        const categoryFilter = (reqUrl.searchParams.get("category") || "").trim().toLowerCase();

        const runs = (store.getState().runs || []).filter((run) => {
          if (q) {
            const haystack = [
              run.runId,
              run.student?.studentId,
              run.input?.studentId,
              run.validation?.normalizedInput?.studentId,
              run.input?.studentName,
              run.validation?.normalizedInput?.studentName
            ]
              .filter(Boolean)
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(q)) return false;
          }
          if (statusFilter && statusFilter !== "ALL") {
            const rStatus = String(run.status || "").toUpperCase();
            const rOutcome = String(run.outcome || "").toUpperCase();
            if (rStatus !== statusFilter && rOutcome !== statusFilter) return false;
          }
          if (categoryFilter && categoryFilter !== "all") {
            const rCat = String(run.ai?.category || "n/a").toLowerCase();
            if (rCat !== categoryFilter) return false;
          }
          return true;
        });

        return sendJson(res, 200, { runs });
      }

      if (pathname === "/api/emails" && req.method === "GET") {
        const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
        const statusFilter = (reqUrl.searchParams.get("status") || "").trim().toUpperCase();
        const categoryFilter = (reqUrl.searchParams.get("category") || "").trim().toLowerCase();

        const state = store.getState();
        const enriched = enrichEmails(state.emails, state.runs).filter((email) => {
          if (q) {
            const haystack = [
              email.to,
              email.subject,
              email.body,
              email.runId,
              email.studentName,
              email.studentId
            ]
              .filter(Boolean)
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(q)) return false;
          }
          if (statusFilter && statusFilter !== "ALL") {
            const eStatus = String(email.deliveryStatus || "").toUpperCase();
            const eTemplate = String(email.template || "").toUpperCase();
            if (eStatus !== statusFilter && eTemplate !== statusFilter) return false;
          }
          if (categoryFilter && categoryFilter !== "all") {
            const eCat = String(email.category || "n/a").toLowerCase();
            if (eCat !== categoryFilter) return false;
          }
          return true;
        });

        return sendJson(res, 200, { emails: enriched });
      }

      if (pathname === "/api/ledger/export" && req.method === "GET") {
        const format = (reqUrl.searchParams.get("format") || "json").trim().toLowerCase();
        const ledger = store.getState().ledger || [];

        if (format === "json") {
          const payload = JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              count: ledger.length,
              ledger
            },
            null,
            2
          );
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": 'attachment; filename="approved-leave-ledger.json"',
            "Content-Length": Buffer.byteLength(payload)
          });
          return res.end(payload);
        }

        if (format === "csv") {
          const csv = buildLedgerCsv(ledger);
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="approved-leave-ledger.csv"',
            "Content-Length": Buffer.byteLength(csv)
          });
          return res.end(csv);
        }

        return sendJson(res, 400, {
          error: 'Unsupported export format. Use "format=json" or "format=csv".'
        });
      }

      if (pathname === "/api/llm/test" && req.method === "POST") {
        await readJsonBody(req);
        const result = await testLlmConnection({ config: resolvedConfig, analyzer });
        return sendJson(res, 200, result);
      }

      if (pathname === "/api/email/status" && req.method === "GET") {
        return sendJson(res, 200, resolvedMailer.getStatus());
      }

      if (pathname === "/api/email/test" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          return sendJson(res, 400, { error: "Request body must be a JSON object." });
        }

        let cleanTo = null;
        if (body.to !== undefined) {
          if (
            typeof body.to !== "string" ||
            /[\r\n]/.test(body.to) ||
            !EMAIL_RE.test(body.to.trim())
          ) {
            return sendJson(res, 400, { error: "Invalid recipient email address." });
          }
          cleanTo = body.to.trim();
        }

        const status = resolvedMailer.getStatus();
        if (!status.configured || status.provider === "local-log") {
          return sendJson(res, 200, {
            ok: false,
            ...status,
            message: "No SMTP or Resend credentials configured; emails stay simulated."
          });
        }

        if (cleanTo) {
          const delivery = await resolvedMailer.sendEmail({
            to: cleanTo,
            subject: "Student Leave Orchestrator — Email Delivery Test",
            body: "This is a live test email from Student Leave Request Orchestrator."
          });
          const ok = delivery.deliveryStatus === "sent";
          const safeDetail = sanitizeErrorMessage(delivery.deliveryDetail || "", resolvedConfig);
          return sendJson(res, 200, {
            ok,
            ...status,
            ...delivery,
            deliveryDetail: safeDetail,
            message: ok
              ? `Test email sent to ${cleanTo}.`
              : sanitizeErrorMessage(delivery.deliveryDetail || "Test email failed.", resolvedConfig)
          });
        }

        return sendJson(res, 200, {
          ok: true,
          ...status,
          message: `Email delivery ready (${status.provider}).`
        });
      }

      if (pathname === "/api/leave-requests" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          return sendJson(res, 400, { error: "Request body must be a JSON object." });
        }
        const run = await engine.submitLeaveRequest(body);
        return sendJson(res, 201, { run });
      }

      const qfMatch = pathname.match(/^\/api\/quick-forms\/([^/]+)\/resolve$/);
      if (qfMatch && req.method === "POST") {
        const taskId = decodeURIComponent(qfMatch[1]);
        const body = await readJsonBody(req);
        const result = engine.resolveQuickForm(taskId, body);
        return sendJson(res, 200, result);
      }

      if (pathname === "/api/runs/sweep-expired" && req.method === "POST") {
        const body = await readJsonBody(req);
        const hours = Number(body.simulateFutureHours || 0);
        const now = new Date(Date.now() + hours * 60 * 60 * 1000);
        const escalated = engine.sweepExpiredRuns(now);
        return sendJson(res, 200, { escalatedCount: escalated.length, escalated });
      }

      if (pathname === "/api/students" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!isPlainObject(body)) {
          return sendJson(res, 400, { error: "Student payload must be a JSON object." });
        }

        if (typeof body.studentId !== "string" || body.studentId.trim().length === 0) {
          return sendJson(res, 400, { error: "studentId must be a non-empty string." });
        }
        if (typeof body.studentName !== "string" || body.studentName.trim().length === 0) {
          return sendJson(res, 400, { error: "studentName must be a non-empty string." });
        }

        if (
          body.studentEmail !== undefined &&
          body.studentEmail !== null &&
          typeof body.studentEmail !== "string"
        ) {
          return sendJson(res, 400, { error: "studentEmail must be a string." });
        }
        if (
          body.department !== undefined &&
          body.department !== null &&
          typeof body.department !== "string"
        ) {
          return sendJson(res, 400, { error: "department must be a string." });
        }
        if (
          body.advisorEmail !== undefined &&
          body.advisorEmail !== null &&
          typeof body.advisorEmail !== "string"
        ) {
          return sendJson(res, 400, { error: "advisorEmail must be a string." });
        }

        let attendancePct = 85;
        if (body.attendancePct !== undefined) {
          const parsedAtt = parseStrictFiniteNumber(body.attendancePct, 0, 100, "attendancePct");
          if (parsedAtt.error) {
            return sendJson(res, 400, { error: parsedAtt.error });
          }
          attendancePct = parsedAtt.value;
        }

        let leaveDaysUsed = 0;
        if (body.leaveDaysUsed !== undefined) {
          const parsedUsed = parseStrictFiniteNumber(
            body.leaveDaysUsed,
            0,
            Number.MAX_SAFE_INTEGER,
            "leaveDaysUsed"
          );
          if (parsedUsed.error) {
            return sendJson(res, 400, { error: parsedUsed.error });
          }
          leaveDaysUsed = parsedUsed.value;
        }

        const saved = store.upsertStudent({
          studentId: body.studentId.trim().toUpperCase(),
          studentName: body.studentName.trim(),
          studentEmail:
            typeof body.studentEmail === "string" ? body.studentEmail.trim().toLowerCase() : "",
          department:
            typeof body.department === "string" && body.department.trim()
              ? body.department.trim()
              : "General Studies",
          attendancePct,
          leaveDaysUsed,
          advisorEmail:
            typeof body.advisorEmail === "string" && body.advisorEmail.trim()
              ? body.advisorEmail.trim().toLowerCase()
              : "faculty.leave@college.edu"
        });
        return sendJson(res, 200, { student: saved });
      }

      if (pathname === "/api/reset" && req.method === "POST") {
        const state = store.reset();
        return sendJson(res, 200, {
          ...state,
          policy: getStorePolicy(store),
          aiProvider: getActiveAiProvider(resolvedConfig),
          emailStatus: resolvedMailer.getStatus(),
          testCases: loadTestCases()
        });
      }

      if (pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: `API route not found: ${req.method} ${pathname}` });
      }

      // Static Assets
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { error: "Method not allowed." });
      }

      const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const resolvedPath = path.resolve(PUBLIC_DIR, relativePath);
      const publicPrefix = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;

      if (resolvedPath !== PUBLIC_DIR && !resolvedPath.startsWith(publicPrefix)) {
        return sendJson(res, 403, { error: "Forbidden." });
      }

      if (!fs.existsSync(resolvedPath) || fs.statSync(resolvedPath).isDirectory()) {
        return sendJson(res, 404, { error: "Not found." });
      }

      const ext = path.extname(resolvedPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const fileData = fs.readFileSync(resolvedPath);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": fileData.length
      });
      return res.end(req.method === "HEAD" ? undefined : fileData);
    } catch (err) {
      const status = err.statusCode || 500;
      const safeError = sanitizeErrorMessage(err?.message || "Internal server error", resolvedConfig);
      return sendJson(res, status, { error: safeError });
    }
  });
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const config = getConfig();
  const server = createAppServer({ config });
  server.listen(config.port, () => {
    console.log(`Student Leave Automation running at http://localhost:${config.port}`);
    console.log(`AI Analyzer mode: ${getActiveAiProvider(config)}`);
    console.log(`Email delivery mode: ${createMailer({ config }).getStatus().provider}`);
  });
}
