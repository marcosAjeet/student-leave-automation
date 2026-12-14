const state = {
  data: null,
  selectedRunId: null,
  runFilters: { q: "", status: "", category: "" },
  emailFilters: { q: "", status: "", category: "" },
  policyDirty: false
};

const els = {
  aiProviderBadge: document.getElementById("aiProviderBadge"),
  testLlmBtn: document.getElementById("testLlmBtn"),
  emailProviderBadge: document.getElementById("emailProviderBadge"),
  testEmailBtn: document.getElementById("testEmailBtn"),
  testEmailToInput: document.getElementById("testEmailToInput"),
  policyBadge: document.getElementById("policyBadge"),
  presetSelect: document.getElementById("presetSelect"),
  runPresetBtn: document.getElementById("runPresetBtn"),
  leaveForm: document.getElementById("leaveForm"),
  datePreview: document.getElementById("datePreview"),
  submitBtn: document.getElementById("submitBtn"),
  sweepBtn: document.getElementById("sweepBtn"),
  resetBtn: document.getElementById("resetBtn"),
  statusToast: document.getElementById("statusToast"),
  runSearchInput: document.getElementById("runSearchInput"),
  runStatusFilter: document.getElementById("runStatusFilter"),
  runCategoryFilter: document.getElementById("runCategoryFilter"),
  runList: document.getElementById("runList"),
  runDetail: document.getElementById("runDetail"),
  quickFormsList: document.getElementById("quickFormsList"),
  emailSearchInput: document.getElementById("emailSearchInput"),
  emailStatusFilter: document.getElementById("emailStatusFilter"),
  emailCategoryFilter: document.getElementById("emailCategoryFilter"),
  emailsList: document.getElementById("emailsList"),
  policyForm: document.getElementById("policyForm"),
  policyMaxAutoApproveDays: document.getElementById("policyMaxAutoApproveDays"),
  policyMinAttendancePct: document.getElementById("policyMinAttendancePct"),
  policyMaxSameDayReviewDays: document.getElementById("policyMaxSameDayReviewDays"),
  policyMaxSemesterLeaveDays: document.getElementById("policyMaxSemesterLeaveDays"),
  savePolicyBtn: document.getElementById("savePolicyBtn"),
  studentForm: document.getElementById("studentForm"),
  sfStudentId: document.getElementById("sfStudentId"),
  sfStudentName: document.getElementById("sfStudentName"),
  sfStudentEmail: document.getElementById("sfStudentEmail"),
  sfDepartment: document.getElementById("sfDepartment"),
  sfAttendancePct: document.getElementById("sfAttendancePct"),
  sfLeaveDaysUsed: document.getElementById("sfLeaveDaysUsed"),
  sfAdvisorEmail: document.getElementById("sfAdvisorEmail"),
  saveStudentBtn: document.getElementById("saveStudentBtn"),
  studentClearBtn: document.getElementById("studentClearBtn"),
  studentsTableWrap: document.getElementById("studentsTableWrap"),
  ledgerTableWrap: document.getElementById("ledgerTableWrap"),
  exportLedgerJsonBtn: document.getElementById("exportLedgerJsonBtn"),
  exportLedgerCsvBtn: document.getElementById("exportLedgerCsvBtn"),
  runsCount: document.getElementById("runsCount"),
  qfCount: document.getElementById("qfCount"),
  emailsCount: document.getElementById("emailsCount"),
  ledgerCount: document.getElementById("ledgerCount")
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const WF_NODES = [
  { id: "trigger", label: "Trigger", x: 12, y: 12, w: 72, h: 34 },
  { id: "validateInput", label: "Validate", x: 104, y: 12, w: 76, h: 34 },
  { id: "checkDetails", label: "Details OK?", x: 200, y: 12, w: 92, h: 34 },
  { id: "lookupStudent", label: "Student", x: 316, y: 12, w: 84, h: 34 },
  { id: "analyzeLeaveAgent", label: "AI Agent", x: 420, y: 12, w: 86, h: 34 },
  { id: "evaluateRules", label: "Policy Rules", x: 526, y: 12, w: 102, h: 34 },
  { id: "askMissingDetails", label: "Missing Email", x: 12, y: 82, w: 114, h: 32 },
  { id: "endMissing", label: "End Missing", x: 12, y: 132, w: 114, h: 32 },
  { id: "terminateFailed", label: "Terminate Failed", x: 12, y: 212, w: 126, h: 32 },
  { id: "routeSwitch", label: "Switch", x: 156, y: 144, w: 80, h: 36 },
  { id: "updateLedger", label: "Update Ledger", x: 276, y: 82, w: 104, h: 32 },
  { id: "sendApprovalEmail", label: "Approval Email", x: 402, y: 82, w: 110, h: 32 },
  { id: "endAutoApproved", label: "End Approved", x: 534, y: 82, w: 114, h: 32 },
  { id: "facultyQuickForm", label: "Quick Form", x: 276, y: 126, w: 92, h: 32 },
  { id: "facultyDecisionCheck", label: "Decision?", x: 388, y: 126, w: 82, h: 32 },
  { id: "endQuickForm", label: "End Quick Form", x: 490, y: 126, w: 106, h: 32 },
  { id: "timeoutEscalate", label: "24h Timeout", x: 388, y: 168, w: 112, h: 30 },
  { id: "emailFacultyAsync", label: "Faculty Email", x: 276, y: 212, w: 104, h: 32 },
  { id: "emailStudentEscalated", label: "Student Email", x: 402, y: 212, w: 110, h: 32 },
  { id: "endAsync", label: "End Async", x: 534, y: 212, w: 114, h: 32 }
];

const WF_EDGES = [
  {
    d: "M 84 29 L 104 29",
    state: (steps) => (steps.has("validateInput") ? "success" : "idle")
  },
  {
    d: "M 180 29 L 200 29",
    state: (steps) => (steps.has("checkDetails") ? "success" : "idle")
  },
  {
    d: "M 292 29 L 316 29",
    label: "Yes",
    labelX: 304,
    labelY: 21,
    state: (steps) => (steps.has("lookupStudent") ? "success" : "idle")
  },
  {
    d: "M 236 46 L 236 60 L 69 60 L 69 82",
    label: "No",
    labelX: 150,
    labelY: 56,
    state: (steps) => (steps.has("askMissingDetails") ? "success" : "idle")
  },
  {
    d: "M 69 114 L 69 132",
    state: (steps) => (steps.has("endMissing") ? "success" : "idle")
  },
  {
    d: "M 400 29 L 420 29",
    state: (steps) => (steps.has("analyzeLeaveAgent") ? "success" : "idle")
  },
  {
    d: "M 506 29 L 526 29",
    state: (steps) => (steps.has("evaluateRules") ? "success" : "idle")
  },
  {
    d: "M 577 46 L 577 69 L 196 69 L 196 144",
    state: (steps) => (steps.has("routeSwitch") ? "success" : "idle")
  },
  {
    d: "M 236 162 L 254 162 L 254 98 L 276 98",
    label: "Auto",
    labelX: 256,
    labelY: 90,
    state: (steps, run) =>
      steps.has("updateLedger") || run?.rules?.routingDecision === "AUTO_APPROVE" ? "success" : "idle"
  },
  {
    d: "M 380 98 L 402 98",
    state: (steps) => (steps.has("sendApprovalEmail") ? "success" : "idle")
  },
  {
    d: "M 512 98 L 534 98",
    state: (steps) => (steps.has("endAutoApproved") ? "success" : "idle")
  },
  {
    d: "M 236 162 L 254 162 L 254 142 L 276 142",
    label: "QF",
    labelX: 258,
    labelY: 134,
    state: (steps) => {
      const qf = steps.get("facultyQuickForm");
      if (!qf) return "idle";
      return qf.status === "WAITING" || qf.status === "TIMED_OUT" ? "waiting" : "success";
    }
  },
  {
    d: "M 368 142 L 388 142",
    state: (steps) => (steps.has("facultyDecisionCheck") ? "success" : "idle")
  },
  {
    d: "M 470 142 L 490 142",
    state: (steps) => (steps.has("endQuickForm") ? "success" : "idle")
  },
  {
    d: "M 322 158 L 322 183 L 388 183",
    state: (steps) => (steps.has("timeoutEscalate") ? "waiting" : "idle")
  },
  {
    d: "M 236 162 L 254 162 L 254 228 L 276 228",
    label: "Async",
    labelX: 252,
    labelY: 220,
    state: (steps) => (steps.has("emailFacultyAsync") ? "success" : "idle")
  },
  {
    d: "M 380 228 L 402 228",
    state: (steps) => (steps.has("emailStudentEscalated") ? "success" : "idle")
  },
  {
    d: "M 512 228 L 534 228",
    state: (steps) => (steps.has("endAsync") ? "success" : "idle")
  },
  {
    d: "M 265 46 L 265 53 L 141 53 L 141 228 L 138 228",
    isError: true,
    state: (steps) => (steps.has("terminateFailed") ? "failed" : "idle")
  }
];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseStrictUtcDate(dateStr) {
  if (typeof dateStr !== "string") return null;
  const trimmed = dateStr.trim();
  if (!DATE_RE.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.toISOString().slice(0, 10) !== trimmed) return null;
  return parsed;
}

function updateDatePreview() {
  if (!els.datePreview) return;
  const startRaw = (els.leaveForm.startDate.value || "").trim();
  const endRaw = (els.leaveForm.endDate.value || "").trim();

  if (!startRaw || !endRaw) {
    els.datePreview.className = "date-preview";
    els.datePreview.textContent = "Enter both Start Date and End Date to calculate leave days.";
    return;
  }

  const start = parseStrictUtcDate(startRaw);
  const end = parseStrictUtcDate(endRaw);
  if (!start || !end) {
    els.datePreview.className = "date-preview err";
    els.datePreview.textContent = "Invalid calendar date (expected YYYY-MM-DD).";
    return;
  }

  if (end < start) {
    els.datePreview.className = "date-preview err";
    els.datePreview.textContent = "End Date cannot be earlier than Start Date.";
    return;
  }

  const days = Math.floor((end - start) / (24 * 60 * 60 * 1000)) + 1;
  const maxAuto = state.data?.policy?.maxAutoApproveDays ?? 3;
  const maxSameDay = state.data?.policy?.maxSameDayReviewDays ?? 5;

  if (days > maxAuto) {
    const limitNote =
      days > maxSameDay
        ? `exceeds ${maxAuto}d auto-approve & ${maxSameDay}d Quick Form limits`
        : `exceeds ${maxAuto}d auto-approve limit`;
    els.datePreview.className = "date-preview warn";
    els.datePreview.textContent = `${days} day(s) requested • ${startRaw} → ${endRaw} (${limitNote})`;
  } else {
    els.datePreview.className = "date-preview ok";
    els.datePreview.textContent = `${days} day(s) requested • ${startRaw} → ${endRaw} (within ${maxAuto}d auto-approve limit)`;
  }
}

function outcomePillClass(outcome, status) {
  if (status === "FAILED" || outcome === "TERMINATED_FAILED") return "pill-danger";
  if (status === "WAITING_HUMAN" || outcome === "PENDING_QUICK_FORM") return "pill-warn";
  if (outcome === "AUTO_APPROVED" || outcome === "FACULTY_APPROVED") return "pill-success";
  if (outcome === "FACULTY_REJECTED") return "pill-danger";
  return "pill-info";
}

function deliveryPillClass(deliveryStatus) {
  if (deliveryStatus === "sent") return "pill-success";
  if (deliveryStatus === "failed") return "pill-danger";
  if (deliveryStatus === "queued") return "pill-warn";
  return "pill-neutral";
}

function showToast(message, variant = false) {
  const mode = variant === true ? "err" : variant === false ? "ok" : variant;
  els.statusToast.textContent = message;
  els.statusToast.className = `toast ${mode}`;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return body;
}

function fillFormFromInput(input) {
  els.leaveForm.studentId.value = input.studentId || "";
  els.leaveForm.studentName.value = input.studentName || "";
  els.leaveForm.studentEmail.value = input.studentEmail || "";
  els.leaveForm.startDate.value = input.startDate || "";
  els.leaveForm.endDate.value = input.endDate || "";
  els.leaveForm.leaveReason.value = input.leaveReason || "";
  els.leaveForm.urgentSameDay.checked = Boolean(input.urgentSameDay);
  els.leaveForm.simulateError.checked = Boolean(input.simulateError);
  updateDatePreview();
}

function readFormInput() {
  return {
    studentId: els.leaveForm.studentId.value,
    studentName: els.leaveForm.studentName.value,
    studentEmail: els.leaveForm.studentEmail.value,
    startDate: els.leaveForm.startDate.value,
    endDate: els.leaveForm.endDate.value,
    leaveReason: els.leaveForm.leaveReason.value,
    urgentSameDay: els.leaveForm.urgentSameDay.checked,
    simulateError: els.leaveForm.simulateError.checked
  };
}

function renderPresets(testCases) {
  const current = els.presetSelect.value;
  els.presetSelect.innerHTML = `<option value="">-- Choose a preset scenario (TC1-TC6) --</option>`;
  testCases.forEach((tc, index) => {
    const opt = document.createElement("option");
    opt.value = String(index);
    opt.textContent = tc.name;
    els.presetSelect.appendChild(opt);
  });
  if (current !== "") {
    els.presetSelect.value = current;
  }
}

function filterRuns(runs) {
  const q = state.runFilters.q.trim().toLowerCase();
  const status = state.runFilters.status;
  const category = state.runFilters.category;

  return runs.filter((run) => {
    if (q) {
      const hay = [
        run.runId,
        run.input?.studentName,
        run.input?.studentId
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (status && run.status !== status && run.outcome !== status) {
      return false;
    }
    if (category) {
      const runCat = run.ai?.category || "n/a";
      if (runCat !== category) return false;
    }
    return true;
  });
}

function enrichEmails(emails, runs) {
  const runMap = new Map((runs || []).map((r) => [r.runId, r]));
  return (emails || []).map((mail) => {
    const run = runMap.get(mail.runId);
    return {
      ...mail,
      studentId: mail.studentId || run?.input?.studentId || "",
      studentName: mail.studentName || run?.input?.studentName || "",
      category: mail.category || run?.ai?.category || "n/a",
      deliveryStatus: mail.deliveryStatus || "simulated",
      deliveryProvider: mail.deliveryProvider || "local-log"
    };
  });
}

function filterEmails(enrichedEmails) {
  const q = state.emailFilters.q.trim().toLowerCase();
  const status = state.emailFilters.status;
  const category = state.emailFilters.category;

  return enrichedEmails.filter((mail) => {
    if (q) {
      const hay = [
        mail.to,
        mail.subject,
        mail.body,
        mail.runId,
        mail.studentName,
        mail.studentId
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (status && mail.deliveryStatus !== status && mail.template !== status) {
      return false;
    }
    if (category && (mail.category || "n/a") !== category) {
      return false;
    }
    return true;
  });
}

function renderRunList(filteredRuns, totalCount) {
  if (!totalCount) {
    els.runList.innerHTML = `<div class="empty-state">No workflow runs yet.</div>`;
    return;
  }
  if (!filteredRuns.length) {
    els.runList.innerHTML = `<div class="empty-state">No runs match the current filter.</div>`;
    return;
  }
  els.runList.innerHTML = filteredRuns
    .map((run) => {
      const selected = run.runId === state.selectedRunId ? "selected" : "";
      const pill = outcomePillClass(run.outcome, run.status);
      const name = run.input?.studentName || "Unknown Student";
      const days = run.validation?.daysRequested || 0;
      return `
        <button class="run-item ${selected}" data-run-id="${escapeHtml(run.runId)}">
          <div class="run-item-top">
            <span class="run-item-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
            <span class="pill ${pill}" title="${escapeHtml(run.outcome)}">${escapeHtml(run.outcome)}</span>
          </div>
          <div class="run-item-sub">
            ${escapeHtml(run.runId)} &bull; ${days} day(s) &bull; ${escapeHtml(run.ai?.category || "n/a")}
          </div>
        </button>
      `;
    })
    .join("");

  els.runList.querySelectorAll(".run-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedRunId = btn.dataset.runId;
      renderAll();
    });
  });
}

function renderWorkflowGraph(run) {
  const stepByNodeId = new Map((run?.trace || []).map((s) => [s.nodeId, s]));

  const edgesSvg = WF_EDGES.map((edge) => {
    const edgeState = edge.state(stepByNodeId, run);
    const classes = ["wf-edge"];
    if (edge.isError) classes.push("wf-edge-error");
    if (edgeState === "success") classes.push("wf-edge-success");
    else if (edgeState === "waiting") classes.push("wf-edge-waiting");
    else if (edgeState === "failed") classes.push("wf-edge-failed");

    const marker =
      edgeState === "success"
        ? "url(#wf-arrow-success)"
        : edgeState === "waiting"
        ? "url(#wf-arrow-waiting)"
        : edgeState === "failed"
        ? "url(#wf-arrow-failed)"
        : edge.isError
        ? "url(#wf-arrow-error)"
        : "url(#wf-arrow-idle)";

    const labelSvg = edge.label
      ? `<text class="wf-edge-label" x="${edge.labelX}" y="${edge.labelY}" text-anchor="middle">${escapeHtml(edge.label)}</text>`
      : "";

    return `<path class="${classes.join(" ")}" d="${edge.d}" marker-end="${marker}" />${labelSvg}`;
  }).join("");

  const nodesSvg = WF_NODES.map((node) => {
    const step = stepByNodeId.get(node.id);
    let stateClass = "wf-node-idle";
    if (step) {
      if (step.status === "FAILED") stateClass = "wf-node-failed";
      else if (step.status === "WAITING" || step.status === "TIMED_OUT") stateClass = "wf-node-waiting";
      else stateClass = "wf-node-success";
    }
    const clickableClass = step ? "wf-node-clickable" : "";
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const title = step ? `${node.label} (${step.status}) — click to inspect trace` : node.label;

    return `
      <g class="wf-node ${stateClass} ${clickableClass}" data-wf-node="${escapeHtml(node.id)}">
        <title>${escapeHtml(title)}</title>
        <rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" />
        <text x="${cx}" y="${cy}">${escapeHtml(node.label)}</text>
      </g>
    `;
  }).join("");

  return `
    <div class="workflow-graph-card">
      <div class="workflow-graph-head">
        <span class="workflow-graph-title">${
          run ? "Live Execution Path (click highlighted nodes to jump to trace)" : "Workflow Blueprint Preview"
        }</span>
        <div class="wf-legend">
          <span class="wf-legend-item"><span class="wf-dot wf-dot-success"></span>Executed</span>
          <span class="wf-legend-item"><span class="wf-dot wf-dot-waiting"></span>Waiting / Timeout</span>
          <span class="wf-legend-item"><span class="wf-dot wf-dot-failed"></span>Failed</span>
          <span class="wf-legend-item"><span class="wf-dot wf-dot-idle"></span>Not Taken</span>
        </div>
      </div>
      <div class="workflow-graph-scroll">
        <svg class="workflow-svg" viewBox="0 0 660 260" role="img" aria-label="Student Leave Workflow Execution Graph">
          <defs>
            <marker id="wf-arrow-idle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#cbd5e1" />
            </marker>
            <marker id="wf-arrow-error" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#fca5a5" />
            </marker>
            <marker id="wf-arrow-success" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#16a34a" />
            </marker>
            <marker id="wf-arrow-waiting" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#d97706" />
            </marker>
            <marker id="wf-arrow-failed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626" />
            </marker>
          </defs>
          ${edgesSvg}
          ${nodesSvg}
        </svg>
      </div>
    </div>
  `;
}

function wireWorkflowGraphClicks() {
  els.runDetail.querySelectorAll(".wf-node-clickable").forEach((g) => {
    g.addEventListener("click", () => {
      const nodeId = g.getAttribute("data-wf-node");
      if (!nodeId) return;
      const target = els.runDetail.querySelector(`.trace-node[data-node-id="${CSS.escape(nodeId)}"]`);
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.remove("trace-node-flash");
      void target.offsetWidth;
      target.classList.add("trace-node-flash");
      setTimeout(() => target.classList.remove("trace-node-flash"), 1400);
    });
  });
}

function renderRunDetail(allRuns, filteredRuns) {
  const run =
    allRuns.find((r) => r.runId === state.selectedRunId) ||
    filteredRuns[0] ||
    allRuns[0];

  if (!run) {
    els.runDetail.innerHTML = `
      ${renderWorkflowGraph(null)}
      <div class="empty-state">
        Select a preset scenario or submit a leave request to inspect the node-by-node execution trace.
      </div>`;
    return;
  }
  state.selectedRunId = run.runId;

  const pill = outcomePillClass(run.outcome, run.status);
  const aiMeta = run.ai
    ? `${run.ai.category} (${run.ai.provider})`
    : "Skipped (0 AI credits)";

  const traceHtml = run.trace
    .map(
      (step, idx) => `
      <div class="trace-node status-${escapeHtml(step.status)}" data-node-id="${escapeHtml(step.nodeId)}">
        <div class="trace-node-head">
          <div>
            <span class="trace-node-type">${idx + 1}. ${escapeHtml(step.nodeType)}</span>
            <div><strong>${escapeHtml(step.title)}</strong></div>
          </div>
          <span class="pill ${
            step.status === "SUCCESS"
              ? "pill-success"
              : step.status === "FAILED"
              ? "pill-danger"
              : "pill-warn"
          }">${escapeHtml(step.status)} (${step.durationMs}ms)</span>
        </div>
        <div class="trace-why">${escapeHtml(step.whyChosen)}</div>
        <details>
          <summary>Inspect Node Output</summary>
          <pre>${escapeHtml(JSON.stringify(step.output, null, 2))}</pre>
        </details>
      </div>
    `
    )
    .join("");

  els.runDetail.innerHTML = `
    <div class="run-summary-card">
      <div class="run-summary-header">
        <div>
          <strong>${escapeHtml(run.input?.studentName || "Unknown Student")}</strong>
          <span class="subtitle">(${escapeHtml(run.runId)})</span>
        </div>
        <span class="pill ${pill}">${escapeHtml(run.status)} &bull; ${escapeHtml(run.outcome)}</span>
      </div>
      <div class="meta-grid">
        <div class="meta-box">
          <div class="meta-label">Days Requested</div>
          <div class="meta-val">${escapeHtml(run.validation?.daysRequested ?? 0)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">AI Classification</div>
          <div class="meta-val">${escapeHtml(aiMeta)}</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">Unclear / Sensitive</div>
          <div class="meta-val">${
            run.ai ? `${run.ai.isUnclear} / ${run.ai.isSensitive}` : "n/a"
          }</div>
        </div>
        <div class="meta-box">
          <div class="meta-label">24h Run Window Ends</div>
          <div class="meta-val">${escapeHtml(new Date(run.expiresAt).toLocaleString())}</div>
        </div>
      </div>
    </div>
    ${renderWorkflowGraph(run)}
    <div class="trace-timeline">${traceHtml}</div>
  `;

  wireWorkflowGraphClicks();
}

function renderQuickForms(quickForms) {
  if (!quickForms.length) {
    els.quickFormsList.innerHTML = `<div class="empty-state">No Faculty Quick Forms generated yet.</div>`;
    return;
  }

  els.quickFormsList.innerHTML = quickForms
    .map((task) => {
      const isPending = task.status === "PENDING";
      const pill =
        task.status === "APPROVED"
          ? "pill-success"
          : task.status === "REJECTED"
          ? "pill-danger"
          : "pill-warn";

      return `
        <div class="card">
          <div class="card-head">
            <div>
              <strong>${escapeHtml(task.studentName)}</strong> (${escapeHtml(task.studentId)})
              &bull; ${escapeHtml(task.department)}
            </div>
            <span class="pill ${pill}">${escapeHtml(task.status)}</span>
          </div>
          <div class="subtitle">
            Dates: ${escapeHtml(task.startDate)} to ${escapeHtml(task.endDate)} (${task.daysRequested} day(s))
            &bull; Attendance: ${task.attendancePct}%
            &bull; Used: ${task.leaveDaysUsed}d
          </div>
          <p><strong>AI Summary:</strong> ${escapeHtml(task.aiSummary)}</p>
          <p><strong>Policy Notes:</strong> ${escapeHtml(task.ruleNotes)}</p>
          ${
            isPending
              ? `
            <div class="qf-actions" data-task-id="${escapeHtml(task.taskId)}">
              <input type="text" class="qf-reviewer" placeholder="Reviewer name (e.g. Dr. Mehta)" value="Dr. Mehta" />
              <input type="text" class="qf-comment" placeholder="Optional faculty comment for student..." />
              <button class="btn btn-success btn-sm qf-approve">Approve</button>
              <button class="btn btn-danger btn-sm qf-reject">Reject</button>
            </div>
          `
              : `
            <div class="subtitle">
              Resolved by ${escapeHtml(task.reviewerName || "System")}
              ${task.facultyComment ? `— "${escapeHtml(task.facultyComment)}"` : ""}
            </div>
          `
          }
        </div>
      `;
    })
    .join("");

  els.quickFormsList.querySelectorAll(".qf-actions").forEach((box) => {
    const taskId = box.dataset.taskId;
    const getPayload = (decision) => ({
      decision,
      reviewerName: box.querySelector(".qf-reviewer").value,
      facultyComment: box.querySelector(".qf-comment").value
    });

    box.querySelector(".qf-approve").addEventListener("click", () => handleResolveQuickForm(taskId, getPayload("APPROVE")));
    box.querySelector(".qf-reject").addEventListener("click", () => handleResolveQuickForm(taskId, getPayload("REJECT")));
  });
}

function renderEmails(enrichedEmails, totalCount) {
  if (!totalCount) {
    els.emailsList.innerHTML = `<div class="empty-state">No outbound emails logged yet.</div>`;
    return;
  }
  if (!enrichedEmails.length) {
    els.emailsList.innerHTML = `<div class="empty-state">No outbound emails match the current filter.</div>`;
    return;
  }

  els.emailsList.innerHTML = enrichedEmails
    .map((mail) => {
      const deliveryStatus = mail.deliveryStatus || "simulated";
      const deliveryClass = deliveryPillClass(deliveryStatus);
      const deliveryMeta = mail.deliveryDetail
        ? `${mail.deliveryProvider || "local-log"} — ${mail.deliveryDetail}`
        : mail.deliveryProvider || "local-log";

      return `
      <div class="card">
        <div class="card-head">
          <div>
            <strong>${escapeHtml(mail.subject)}</strong>
            <div class="subtitle">
              To: ${escapeHtml(mail.to)} (${escapeHtml(mail.recipientRole)})
              &bull; Run: ${escapeHtml(mail.runId)}
              ${mail.studentName ? `&bull; ${escapeHtml(mail.studentName)} (${escapeHtml(mail.studentId)})` : ""}
              &bull; Category: ${escapeHtml(mail.category || "n/a")}
            </div>
            <div class="subtitle" title="${escapeHtml(deliveryMeta)}">
              Delivery: ${escapeHtml(deliveryMeta)}
            </div>
          </div>
          <div class="email-badges">
            <span class="pill ${deliveryClass}">${escapeHtml(deliveryStatus)}</span>
            <span class="pill pill-info">${escapeHtml(mail.template)}</span>
          </div>
        </div>
        <div class="email-body">${escapeHtml(mail.body)}</div>
      </div>
    `;
    })
    .join("");
}

function fillStudentForm(student) {
  els.sfStudentId.value = student.studentId || "";
  els.sfStudentName.value = student.studentName || "";
  els.sfStudentEmail.value = student.studentEmail || "";
  els.sfDepartment.value = student.department || "";
  els.sfAttendancePct.value = student.attendancePct ?? 85;
  els.sfLeaveDaysUsed.value = student.leaveDaysUsed ?? 0;
  els.sfAdvisorEmail.value = student.advisorEmail || "";
}

function clearStudentForm() {
  els.sfStudentId.value = "";
  els.sfStudentName.value = "";
  els.sfStudentEmail.value = "";
  els.sfDepartment.value = "";
  els.sfAttendancePct.value = 85;
  els.sfLeaveDaysUsed.value = 0;
  els.sfAdvisorEmail.value = "";
}

function syncPolicyForm(policy) {
  if (!policy || state.policyDirty) return;
  els.policyMaxAutoApproveDays.value = policy.maxAutoApproveDays ?? 3;
  els.policyMinAttendancePct.value = policy.minAttendancePct ?? 75;
  els.policyMaxSameDayReviewDays.value = policy.maxSameDayReviewDays ?? 5;
  els.policyMaxSemesterLeaveDays.value = policy.maxSemesterLeaveDays ?? 10;
}

function renderLedger(studentsMap, ledger, policy) {
  const maxSemesterDays = policy?.maxSemesterLeaveDays ?? 10;
  const students = Object.values(studentsMap || {});

  els.studentsTableWrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>ID</th>
          <th>Name</th>
          <th>Dept</th>
          <th>Attendance</th>
          <th>Leave Used</th>
          <th>Advisor</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        ${students
          .map(
            (s) => `
          <tr>
            <td><strong>${escapeHtml(s.studentId)}</strong></td>
            <td>${escapeHtml(s.studentName)}</td>
            <td>${escapeHtml(s.department)}</td>
            <td>${s.attendancePct}%</td>
            <td>${s.leaveDaysUsed} / ${maxSemesterDays} days</td>
            <td>${escapeHtml(s.advisorEmail)}</td>
            <td>
              <button type="button" class="btn btn-secondary btn-sm btn-edit-student" data-student-id="${escapeHtml(s.studentId)}">Edit</button>
            </td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;

  els.studentsTableWrap.querySelectorAll(".btn-edit-student").forEach((btn) => {
    btn.addEventListener("click", () => {
      const student = studentsMap?.[btn.dataset.studentId];
      if (!student) return;
      fillStudentForm(student);
      els.studentForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
      els.sfStudentName.focus();
      showToast(`Loaded ${student.studentId} into Add / Edit Student form.`, "info");
    });
  });

  if (!ledger.length) {
    els.ledgerTableWrap.innerHTML = `<div class="empty-state">No approved leaves recorded yet.</div>`;
    return;
  }

  els.ledgerTableWrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Student</th>
          <th>Category</th>
          <th>Dates</th>
          <th>Days</th>
          <th>Approved By</th>
          <th>New Total</th>
        </tr>
      </thead>
      <tbody>
        ${ledger
          .map(
            (entry) => `
          <tr>
            <td>${escapeHtml(entry.studentName)} (${escapeHtml(entry.studentId)})</td>
            <td><span class="pill pill-neutral">${escapeHtml(entry.category)}</span></td>
            <td>${escapeHtml(entry.startDate)} → ${escapeHtml(entry.endDate)}</td>
            <td>${entry.daysRequested}</td>
            <td>${escapeHtml(entry.approvedBy)}</td>
            <td>${entry.totalUsedAfter} days</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function renderTopbarStatus(d) {
  els.aiProviderBadge.textContent = `AI: ${d.aiProvider}`;
  els.policyBadge.textContent = `Max Auto: ${d.policy.maxAutoApproveDays}d • Min Attendance: ${d.policy.minAttendancePct}% • Limit: ${d.policy.maxSemesterLeaveDays}d`;

  const emailStatus = d.emailStatus;
  if (emailStatus?.configured) {
    els.emailProviderBadge.textContent = `Email: ${emailStatus.provider}`;
    els.emailProviderBadge.className = "pill pill-success";
    els.emailProviderBadge.title = emailStatus.detail || "";
  } else {
    els.emailProviderBadge.textContent = `Email: ${emailStatus?.mode === "simulated" ? "simulated" : "simulated (local-log)"}`;
    els.emailProviderBadge.className = "pill pill-neutral";
    els.emailProviderBadge.title = emailStatus?.detail || "Simulated locally";
  }
}

function renderAll() {
  const d = state.data;
  if (!d) return;

  renderTopbarStatus(d);
  syncPolicyForm(d.policy);

  const pendingQfCount = d.quickForms.filter((q) => q.status === "PENDING").length;
  els.runsCount.textContent = String(d.runs.length);
  els.qfCount.textContent = String(pendingQfCount);
  els.emailsCount.textContent = String(d.emails.length);
  els.ledgerCount.textContent = String(d.ledger.length);

  const filteredRuns = filterRuns(d.runs);
  renderRunList(filteredRuns, d.runs.length);
  renderRunDetail(d.runs, filteredRuns);
  renderQuickForms(d.quickForms);

  const enrichedEmails = enrichEmails(d.emails, d.runs);
  const filteredEmails = filterEmails(enrichedEmails);
  renderEmails(filteredEmails, d.emails.length);

  renderLedger(d.students, d.ledger, d.policy);
  updateDatePreview();
}

async function refreshState() {
  state.data = await apiJson("/api/state");
  renderPresets(state.data.testCases || []);
  renderAll();
}

async function submitWorkflow(payload) {
  els.submitBtn.disabled = true;
  els.runPresetBtn.disabled = true;
  try {
    const { run } = await apiJson("/api/leave-requests", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    state.selectedRunId = run.runId;
    await refreshState();
    showToast(`Run ${run.runId} finished with outcome: ${run.outcome}`, run.status === "FAILED");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    els.submitBtn.disabled = false;
    els.runPresetBtn.disabled = false;
  }
}

async function handleResolveQuickForm(taskId, payload) {
  try {
    const result = await apiJson(`/api/quick-forms/${encodeURIComponent(taskId)}/resolve`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    state.selectedRunId = result.run.runId;
    await refreshState();
    showToast(`Quick Form ${taskId} resolved: ${result.run.outcome}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function downloadExport(format, filename) {
  try {
    const res = await fetch(`/api/ledger/export?format=${encodeURIComponent(format)}`);
    if (!res.ok) {
      let msg = `Export failed (HTTP ${res.status})`;
      try {
        const body = await res.json();
        if (body.error) msg = body.error;
      } catch {
        // ignore parse failure
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${filename}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

function setupEvents() {
  document.querySelectorAll(".tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      tabBtn.classList.add("active");
      document.getElementById(`tab-${tabBtn.dataset.tab}`).classList.add("active");
    });
  });

  els.leaveForm.startDate.addEventListener("input", updateDatePreview);
  els.leaveForm.startDate.addEventListener("change", updateDatePreview);
  els.leaveForm.endDate.addEventListener("input", updateDatePreview);
  els.leaveForm.endDate.addEventListener("change", updateDatePreview);

  els.presetSelect.addEventListener("change", () => {
    const idx = els.presetSelect.value;
    if (idx === "" || !state.data?.testCases?.[idx]) return;
    fillFormFromInput(state.data.testCases[idx].input);
  });

  els.runPresetBtn.addEventListener("click", async () => {
    const idx = els.presetSelect.value;
    if (idx === "" || !state.data?.testCases?.[idx]) {
      showToast("Pick a preset scenario from the dropdown first.", true);
      return;
    }
    const payload = state.data.testCases[idx].input;
    fillFormFromInput(payload);
    await submitWorkflow(payload);
  });

  els.leaveForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    await submitWorkflow(readFormInput());
  });

  els.runSearchInput.addEventListener("input", () => {
    state.runFilters.q = els.runSearchInput.value;
    renderAll();
  });
  els.runStatusFilter.addEventListener("change", () => {
    state.runFilters.status = els.runStatusFilter.value;
    renderAll();
  });
  els.runCategoryFilter.addEventListener("change", () => {
    state.runFilters.category = els.runCategoryFilter.value;
    renderAll();
  });

  els.emailSearchInput.addEventListener("input", () => {
    state.emailFilters.q = els.emailSearchInput.value;
    renderAll();
  });
  els.emailStatusFilter.addEventListener("change", () => {
    state.emailFilters.status = els.emailStatusFilter.value;
    renderAll();
  });
  els.emailCategoryFilter.addEventListener("change", () => {
    state.emailFilters.category = els.emailCategoryFilter.value;
    renderAll();
  });

  [
    els.policyMaxAutoApproveDays,
    els.policyMinAttendancePct,
    els.policyMaxSameDayReviewDays,
    els.policyMaxSemesterLeaveDays
  ].forEach((input) => {
    input.addEventListener("input", () => {
      state.policyDirty = true;
    });
  });

  els.policyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.savePolicyBtn.disabled = true;
    try {
      const payload = {
        maxAutoApproveDays: Number(els.policyMaxAutoApproveDays.value),
        minAttendancePct: Number(els.policyMinAttendancePct.value),
        maxSameDayReviewDays: Number(els.policyMaxSameDayReviewDays.value),
        maxSemesterLeaveDays: Number(els.policyMaxSemesterLeaveDays.value)
      };
      const { policy } = await apiJson("/api/policy", {
        method: "PATCH",
        body: JSON.stringify(payload)
      });
      state.policyDirty = false;
      if (state.data) {
        state.data.policy = policy;
      }
      renderAll();
      showToast(
        `Policy updated: Max Auto ${policy.maxAutoApproveDays}d, Min Attendance ${policy.minAttendancePct}%, Semester Limit ${policy.maxSemesterLeaveDays}d.`
      );
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.savePolicyBtn.disabled = false;
    }
  });

  els.studentForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    els.saveStudentBtn.disabled = true;
    try {
      const payload = {
        studentId: els.sfStudentId.value,
        studentName: els.sfStudentName.value,
        studentEmail: els.sfStudentEmail.value,
        department: els.sfDepartment.value,
        advisorEmail: els.sfAdvisorEmail.value
      };
      if (els.sfAttendancePct.value.trim() !== "") {
        payload.attendancePct = Number(els.sfAttendancePct.value);
      }
      if (els.sfLeaveDaysUsed.value.trim() !== "") {
        payload.leaveDaysUsed = Number(els.sfLeaveDaysUsed.value);
      }
      const { student } = await apiJson("/api/students", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      clearStudentForm();
      await refreshState();
      showToast(`Student ${student.studentName} (${student.studentId}) saved.`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.saveStudentBtn.disabled = false;
    }
  });

  els.studentClearBtn.addEventListener("click", () => {
    clearStudentForm();
  });

  els.exportLedgerJsonBtn.addEventListener("click", () => {
    downloadExport("json", "approved-leave-ledger.json");
  });

  els.exportLedgerCsvBtn.addEventListener("click", () => {
    downloadExport("csv", "approved-leave-ledger.csv");
  });

  els.testLlmBtn.addEventListener("click", async () => {
    els.testLlmBtn.disabled = true;
    try {
      const res = await apiJson("/api/llm/test", { method: "POST", body: "{}" });
      if (res.ok) {
        showToast(`Live LLM verified: ${res.provider} (${res.latencyMs}ms, sample: ${res.sampleCategory})`);
      } else if (!res.configured) {
        showToast(res.message || "No GEMINI_API_KEY or OPENAI_API_KEY configured; using local-nlp.", "info");
      } else {
        showToast(`${res.message} ${res.error ? `(${res.error})` : ""}`.trim(), "warn");
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.testLlmBtn.disabled = false;
    }
  });

  els.testEmailBtn.addEventListener("click", async () => {
    els.testEmailBtn.disabled = true;
    try {
      const to = (els.testEmailToInput?.value || "").trim();
      const body = to ? { to } : {};
      const res = await apiJson("/api/email/test", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (!res.configured) {
        showToast(res.message || "No SMTP or Resend credentials configured; emails stay simulated.", "info");
      } else if (res.ok) {
        showToast(res.message || res.deliveryDetail || `Email connector ready (${res.provider}).`);
      } else {
        showToast(res.deliveryDetail || res.message || "Email test failed.", true);
      }
      await refreshState();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.testEmailBtn.disabled = false;
    }
  });

  els.sweepBtn.addEventListener("click", async () => {
    try {
      const res = await apiJson("/api/runs/sweep-expired", {
        method: "POST",
        body: JSON.stringify({ simulateFutureHours: 25 })
      });
      await refreshState();
      showToast(`24h Escalation Check: ${res.escalatedCount} waiting run(s) auto-escalated.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  els.resetBtn.addEventListener("click", async () => {
    try {
      state.data = await apiJson("/api/reset", { method: "POST", body: "{}" });
      state.selectedRunId = null;
      state.policyDirty = false;
      renderPresets(state.data.testCases || []);
      renderAll();
      showToast("Demo data reset to initial state.");
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

setupEvents();
updateDatePreview();
refreshState().then(() => {
  if (state.data?.testCases?.[0]) {
    els.presetSelect.value = "0";
    fillFormFromInput(state.data.testCases[0].input);
  }
});
