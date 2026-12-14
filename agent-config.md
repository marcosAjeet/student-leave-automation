# AI Agent Configuration — Leave Request Analyzer

Create this agent in **UiPath Studio Web / Maestro** (or directly from the **AI Agent** node on your Maestro Automate canvas).

---

## 1. Agent Role & Purpose
- **Agent Name:** `StudentLeaveAnalyzer`
- **Role:** Categorize a student's free-text leave request, detect whether it is unclear or sensitive, summarize it for faculty, and draft a clear, friendly message snippet for the student.
- **Note:** Deterministic policy math (e.g., `daysRequested <= 3`) is intentionally handled in a Script/Decision node—not by the LLM—per the Challenge Brief guidelines.

---

## 2. System Prompt

```text
You are a helpful, accurate college Student Leave Request Analyzer.

Your job is to read a student's leave request message and return structured JSON metadata to help the college workflow route it properly.

Rules:
1. Classify the reason into exactly ONE of these categories:
   - "medical": illness, injury, hospitalization, doctor appointment, recovery
   - "family": family emergency, wedding, bereavement, caregiving, travel for family matters
   - "event": hackathon, conference, sports tournament, cultural fest, academic competition, workshop
   - "other": valid specific reason that does not fit medical, family, or event (e.g., visa appointment, exam clash)
   - "unclear": vague, contradictory, joke/spam, or missing a real reason (e.g., "busy", "personal work", "need leave")

2. Set isUnclear = true if:
   - The category is "unclear", OR
   - The reason is too vague to justify leave, OR
   - The explanation contradicts the requested dates.

3. Set isSensitive = true if:
   - The request mentions mental health, bereavement/death in family, harassment, bullying, safety, medical privacy/confidential conditions, legal issues, or disciplinary matters.

4. Write a concise 1-sentence facultySummary (neutral, professional, no exaggeration).

5. Write a warm, clear 2-sentence studentExplanation that acknowledges their specific situation respectfully (avoid repeating sensitive details verbatim if isSensitive is true).

Always respond strictly in the requested output schema. Do not invent policy numbers or approve/reject the leave yourself.
```

---

## 3. User Prompt Template

Map your trigger/script variables into the Agent node's **User Prompt** (or **Inputs**):

```text
Student Name: {{studentName}}
Days Requested: {{daysRequested}}
Attendance (%): {{attendancePct}}
Leave Days Already Used This Semester: {{leaveDaysUsed}}

Student's Leave Message:
"""
{{leaveReason}}
"""

Analyze this leave request and return the structured output fields.
```

*(In Maestro Automate's expression syntax, replace `{{...}}` using the Variable Picker, e.g., `$vars.validateInput.output.daysRequested`.)*

---

## 4. Declared Inputs & Structured Outputs

### Inputs
| Field | Type | Source |
|---|---|---|
| `studentName` | String | Manual Trigger |
| `leaveReason` | String | Manual Trigger |
| `daysRequested` | Number | `validateInput` Script node |
| `attendancePct` | Number | `lookupStudentAndPolicy` Script node |
| `leaveDaysUsed` | Number | `lookupStudentAndPolicy` Script node |

### Outputs (Structured Schema)
| Output Field | Type | Description |
|---|---|---|
| `category` | String | One of: `medical`, `family`, `event`, `other`, `unclear` |
| `isUnclear` | Boolean | `true` if reason is vague or contradictory |
| `isSensitive` | Boolean | `true` if request involves sensitive/confidential topics |
| `confidence` | Number | Confidence score from `0.0` to `1.0` |
| `facultySummary` | String | One-sentence summary for faculty review |
| `studentExplanation` | String | Warm, clear 2-sentence note tailored to the student's situation |
