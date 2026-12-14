import { getConfig } from "./config.js";

export const VALID_CATEGORIES = new Set(["medical", "family", "event", "other", "unclear"]);

export const AGENT_SYSTEM_PROMPT = `You are a helpful, accurate college Student Leave Request Analyzer.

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

Respond strictly as a JSON object with keys: category, isUnclear, isSensitive, confidence, facultySummary, studentExplanation.`;

const SENSITIVE_PATTERNS = [
  /\bbereavement\b/i,
  /\bpassed away\b/i,
  /\bdeath\b/i,
  /\bfuneral\b/i,
  /\bmental health\b/i,
  /\bemotional distress\b/i,
  /\bdepression\b/i,
  /\banxiety\b/i,
  /\bpanic attack\b/i,
  /\bcounseling\b/i,
  /\btherapy\b/i,
  /\bharassment\b/i,
  /\bbullying\b/i,
  /\bassault\b/i,
  /\blegal\b/i,
  /\bpolice\b/i,
  /\bdisciplinary\b/i,
  /\bconfidential\b/i,
  /\bhospitaliz/i,
  /\bsurgery\b/i
];

const VAGUE_PATTERNS = [
  /^\s*(personal work|some work|urgent work|busy|need leave|leave needed|not coming|won't come|cant come|can't come|private|other)\s*\.?\s*$/i,
  /\bsome personal work\b/i,
  /\bpersonal reasons?\b/i,
  /\bpersonal work\b/i,
  /\bwon't come\b/i,
  /\bnot feeling like\b/i
];

const CATEGORY_KEYWORDS = {
  medical: [
    "fever", "sick", "ill", "illness", "doctor", "clinic", "hospital", "injury",
    "fracture", "sprain", "migraine", "headache", "cold", "flu", "infection",
    "dental", "dentist", "medication", "bed rest", "medical", "unwell", "stomach",
    "viral", "cough", "sore throat", "checkup", "appointment", "recovery"
  ],
  family: [
    "family", "wedding", "marriage", "parents", "mother", "father", "sister",
    "brother", "grandparent", "grandmother", "grandfather", "cousin", "relative",
    "bereavement", "funeral", "passed away", "caregiving", "hometown", "ceremony"
  ],
  event: [
    "hackathon", "conference", "tournament", "sports", "match", "inter-college",
    "competition", "workshop", "seminar", "symposium", "fest", "robotics",
    "olympiad", "debate", "presentation", "representing", "debate", "coding contest"
  ],
  other: [
    "visa", "passport", "embassy", "government", "court", "internship interview",
    "placement", "exam clash", "driving test", "scholarship interview"
  ]
};

/**
 * Deterministic zero-dependency NLP analyzer used offline or as a resilient fallback.
 */
export function analyzeLeaveLocally(payload) {
  const text = (payload.leaveReason || "").trim();
  const lower = text.toLowerCase();
  const daysRequested = Number(payload.daysRequested || 1);

  const isSensitive = SENSITIVE_PATTERNS.some((re) => re.test(text));

  // Score each category by keyword matches
  const scores = { medical: 0, family: 0, event: 0, other: 0 };
  for (const [cat, words] of Object.entries(CATEGORY_KEYWORDS)) {
    for (const word of words) {
      if (lower.includes(word)) {
        scores[cat] += 1;
      }
    }
  }

  let bestCategory = "unclear";
  let bestScore = 0;
  for (const [cat, score] of Object.entries(scores)) {
    if (score > bestScore) {
      bestScore = score;
      bestCategory = cat;
    }
  }

  // Detect vague phrasing or obvious day-count contradiction
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  const matchesVague = VAGUE_PATTERNS.some((re) => re.test(text));
  let dayContradiction = false;
  const explicitDayMatch = lower.match(/\bfor\s+(\d+)\s+days?\b/);
  if (explicitDayMatch) {
    const mentionedDays = Number(explicitDayMatch[1]);
    if (mentionedDays > 0 && Math.abs(mentionedDays - daysRequested) >= 2) {
      dayContradiction = true;
    }
  }

  const isUnclear =
    bestCategory === "unclear" ||
    matchesVague ||
    dayContradiction ||
    (wordCount < 4 && bestScore === 0);

  if (isUnclear && bestScore === 0) {
    bestCategory = "unclear";
  }

  let confidence = 0.88;
  if (isUnclear) {
    confidence = 0.54;
  } else if (bestScore >= 2) {
    confidence = 0.94;
  }

  let facultySummary = "";
  if (isSensitive) {
    facultySummary = `${payload.studentName} requested ${daysRequested} day(s) of ${bestCategory === "unclear" ? "personal" : bestCategory} leave involving a sensitive personal situation requiring confidential faculty review.`;
  } else if (isUnclear) {
    facultySummary = `${payload.studentName} requested ${daysRequested} day(s) of leave, but the stated reason ("${text}") is too vague or inconsistent for automatic approval.`;
  } else {
    facultySummary = `${payload.studentName} requested ${daysRequested} day(s) of ${bestCategory} leave: "${text.length > 120 ? `${text.slice(0, 117)}...` : text}".`;
  }

  let studentExplanation = "";
  if (isSensitive) {
    studentExplanation =
      "We understand you are going through a difficult personal situation and appreciate you reaching out. To handle your request with appropriate care and privacy, we have routed it directly to your faculty advisor.";
  } else if (isUnclear) {
    studentExplanation =
      "Thank you for submitting your leave request. Because the reason provided was brief or needs a little more context, a faculty member is reviewing it before confirming.";
  } else if (bestCategory === "medical") {
    studentExplanation =
      "We hope you feel better soon and get the rest you need. Your medical leave details have been recorded clearly with your department.";
  } else if (bestCategory === "event") {
    studentExplanation =
      "Best of luck representing your skills at the event! Your academic/co-curricular event leave details have been logged cleanly.";
  } else if (bestCategory === "family") {
    studentExplanation =
      "Thank you for letting us know about your family commitments in advance. Your leave details have been processed clearly according to college guidelines.";
  } else {
    studentExplanation =
      "Thank you for sharing the details of your schedule conflict. Your leave request has been logged clearly with your department.";
  }

  return {
    category: bestCategory,
    isUnclear,
    isSensitive,
    confidence,
    facultySummary,
    studentExplanation,
    provider: "local-nlp"
  };
}

function normalizeAgentResult(raw, provider) {
  const category = VALID_CATEGORIES.has(raw?.category) ? raw.category : "unclear";
  const confidenceNum = Number(raw?.confidence);
  return {
    category,
    isUnclear: Boolean(raw?.isUnclear) || category === "unclear",
    isSensitive: Boolean(raw?.isSensitive),
    confidence: Number.isFinite(confidenceNum)
      ? Math.min(1, Math.max(0, Number(confidenceNum.toFixed(2))))
      : 0.8,
    facultySummary:
      typeof raw?.facultySummary === "string" && raw.facultySummary.trim()
        ? raw.facultySummary.trim()
        : "Student submitted a leave request for review.",
    studentExplanation:
      typeof raw?.studentExplanation === "string" && raw.studentExplanation.trim()
        ? raw.studentExplanation.trim()
        : "Thank you for submitting your leave request.",
    provider
  };
}

function buildUserPrompt(payload) {
  return `Student Name: ${payload.studentName}
Days Requested: ${payload.daysRequested}
Attendance (%): ${payload.attendancePct}
Leave Days Already Used This Semester: ${payload.leaveDaysUsed}

Student's Leave Message:
"""
${payload.leaveReason}
"""

Analyze this leave request and return the structured output fields.`;
}

async function callGemini(payload, apiKey, model) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: AGENT_SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: buildUserPrompt(payload) }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json"
      }
    })
  });
  if (!res.ok) {
    throw new Error(`Gemini API HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned empty content");
  return normalizeAgentResult(JSON.parse(text), `gemini:${model}`);
}

async function callOpenAI(payload, apiKey, model) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: AGENT_SYSTEM_PROMPT },
        { role: "user", content: buildUserPrompt(payload) }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`OpenAI API HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error("OpenAI returned empty content");
  return normalizeAgentResult(JSON.parse(text), `openai:${model}`);
}

export function sanitizeErrorMessage(err, config = {}) {
  let msg = err instanceof Error ? err.message : String(err ?? "Unknown error");
  const secrets = [
    config.geminiApiKey,
    config.openaiApiKey,
    config.resendApiKey,
    config.smtpPass
  ].filter((s) => typeof s === "string" && s.length > 0);
  for (const secret of secrets) {
    msg = msg.split(secret).join("[REDACTED]");
  }
  msg = msg.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  msg = msg.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");
  return msg;
}

/**
 * Analyzes a leave request using Gemini or OpenAI when configured,
 * falling back seamlessly to the local NLP analyzer.
 */
export async function analyzeLeaveRequest(payload, options = {}) {
  const config = options.config || getConfig();
  if (options.forceLocal !== true) {
    if (config.geminiApiKey) {
      try {
        return await callGemini(payload, config.geminiApiKey, config.geminiModel);
      } catch (err) {
        const local = analyzeLeaveLocally(payload);
        return { ...local, fallbackReason: sanitizeErrorMessage(err, config) };
      }
    }
    if (config.openaiApiKey) {
      try {
        return await callOpenAI(payload, config.openaiApiKey, config.openaiModel);
      } catch (err) {
        const local = analyzeLeaveLocally(payload);
        return { ...local, fallbackReason: sanitizeErrorMessage(err, config) };
      }
    }
  }
  return analyzeLeaveLocally(payload);
}

/**
 * Verifies configured live LLM credentials (Gemini/OpenAI) with a lightweight 1-day probe.
 */
export async function testLlmConnection({ config = getConfig(), analyzer = analyzeLeaveRequest } = {}) {
  if (!config?.geminiApiKey && !config?.openaiApiKey) {
    return {
      ok: false,
      configured: false,
      provider: "local-nlp (offline)",
      latencyMs: 0,
      message: "No GEMINI_API_KEY or OPENAI_API_KEY set in .env; using offline local-nlp analyzer."
    };
  }

  const configuredProvider = config.geminiApiKey
    ? `gemini:${config.geminiModel || "gemini-2.5-flash"}`
    : `openai:${config.openaiModel || "gpt-4o-mini"}`;

  const probePayload = {
    studentName: "Test Student",
    leaveReason: "I have a fever and my doctor advised 1 day of rest.",
    daysRequested: 1,
    attendancePct: 90,
    leaveDaysUsed: 1
  };

  const startedAt = Date.now();
  try {
    const result = await analyzer(probePayload, { config, forceLocal: false });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!result?.fallbackReason && result?.provider && result.provider !== "local-nlp") {
      return {
        ok: true,
        configured: true,
        provider: result.provider,
        latencyMs,
        sampleCategory: result.category,
        message: "Live LLM verified."
      };
    }

    return {
      ok: false,
      configured: true,
      provider: configuredProvider,
      fallbackProvider: result?.provider || "local-nlp",
      latencyMs,
      error: sanitizeErrorMessage(result?.fallbackReason || "Analyzer fell back to local-nlp.", config),
      message: "Live LLM probe failed; fell back to local-nlp."
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      provider: configuredProvider,
      fallbackProvider: "local-nlp",
      latencyMs: Math.max(0, Date.now() - startedAt),
      error: sanitizeErrorMessage(err, config),
      message: "Live LLM probe failed; fell back to local-nlp."
    };
  }
}
