# Student Leave Request Orchestrator

A standalone, zero-dependency Node.js web application implementing an **agentic student leave request workflow**—complete with an interactive visual execution trace, AI leave analyzer, deterministic policy engine, same-day Faculty Quick Forms, 24-hour workflow guardrail, outbound email log, and persistent student leave ledger.

No external cloud account or UiPath signup is required. It runs out-of-the-box offline using a built-in Local Smart NLP Analyzer, and optionally connects to **Gemini** or **OpenAI** if you provide an API key in `.env`.

---

## Quick Start

```bash
# 1. Start the server (Node.js 20+ required; tested on Node 26)
npm start

# 2. Open the dashboard in your browser
# http://localhost:3000

# 3. Run the automated test suite
npm test
```

---

## Features & Workflow Architecture

```text
[Manual / Form Trigger]
        │
        ▼
[1. Script: Validate Input & Calculate Days] ──► (Missing / Invalid) ──► [Email Student] ──► [End]
        │ (Complete)
        ▼
[2. Script: Lookup Student & Leave Policy (JSON Store)]
        │
        ▼
[3. AI Agent: Categorize Reason & Detect Sensitive/Unclear]
        │
        ▼
[4. Script: Deterministic Policy Evaluator]
        │
        ▼
[5. Switch Router]
   ├── AUTO_APPROVE ──────────────► [Update Ledger] ──► [Friendly Approval Email] ──► [End]
   ├── SAME_DAY_FACULTY ──────────► [Quick Form (Approve/Reject)] ──► [Ledger & Email] ──► [End]
   └── ASYNC_FACULTY_ESCALATION ──► [Email Advisor + Email Student] ──► [End (24h Rule)]

   * Error Path on any protected step ──► [Terminate Node (Failed)]
```

### Key Design Highlights
- **Early Input Validation:** Missing or invalid fields (such as impossible calendar dates or `endDate < startDate`) are caught before calling the AI Agent, sending a missing-details email and closing the run cleanly.
- **AI for Language, Code for Math:** The AI Agent handles natural-language classification (`medical`, `family`, `event`, `other`, `unclear`), sensitivity detection, and empathetic explanation drafting. Numerical limits (`maxAutoApproveDays = 3`, `minAttendancePct = 75%`, `maxSemesterLeaveDays = 10`) are enforced deterministically in [src/workflow/nodes.js](file:///e:/uiPath/src/workflow/nodes.js).
- **24-Hour Run Guardrail:** Multi-day or sensitive cases escalate asynchronously via email and end immediately. Same-day Faculty Quick Forms carry a 24-hour deadline and auto-escalate if unanswered (`sweepExpiredRuns`).
- **Dual-Mode AI Agent ([src/agent.js](file:///e:/uiPath/src/agent.js)):**
  - **Offline default:** Built-in `local-nlp` analyzer with zero API keys required.
  - **Optional Live LLM:** Copy `.env.example` to `.env` and set `GEMINI_API_KEY` or `OPENAI_API_KEY`.

---

## Project Structure

- [server.js](file:///e:/uiPath/server.js) — HTTP server, static file hosting, and REST API
- [src/config.js](file:///e:/uiPath/src/config.js) — `.env` loader and leave policy constants
- [src/store.js](file:///e:/uiPath/src/store.js) — File-backed persistent JSON store (`data/store.json`)
- [src/agent.js](file:///e:/uiPath/src/agent.js) — AI Leave Analyzer (Gemini / OpenAI / Local NLP fallback)
- [src/workflow/nodes.js](file:///e:/uiPath/src/workflow/nodes.js) — Validation, SIS lookup, rule evaluator, and email builders
- [src/workflow/engine.js](file:///e:/uiPath/src/workflow/engine.js) — Workflow orchestrator, trace recorder, Quick Form resume, 24h sweep
- [public/index.html](file:///e:/uiPath/public/index.html), [public/styles.css](file:///e:/uiPath/public/styles.css), [public/app.js](file:///e:/uiPath/public/app.js) — Interactive dashboard UI
- [test-cases.json](file:///e:/uiPath/test-cases.json) — 6 preset test scenarios (`TC1`–`TC6`)
- [tests/workflow.test.js](file:///e:/uiPath/tests/workflow.test.js), [tests/api.test.js](file:///e:/uiPath/tests/api.test.js) — Automated unit & HTTP integration tests
