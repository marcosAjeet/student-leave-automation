import net from "node:net";
import tls from "node:tls";
import { getConfig } from "./config.js";

const SMTP_TIMEOUT_MS = 10000;
const RESEND_TIMEOUT_MS = 10000;

function stripCrlf(value, replacement = " ") {
  return String(value ?? "").replace(/[\r\n]+/g, replacement).trim();
}

function extractEnvelopeAddress(value) {
  const firstLine = String(value ?? "").split(/[\r\n]/)[0].trim();
  const angleMatch = firstLine.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : firstLine).replace(/[<>]/g, "").trim();
}

function redactSecrets(text, cfg = {}) {
  let out = String(text ?? "");
  const secrets = [cfg.smtpPass, cfg.resendApiKey, cfg.geminiApiKey, cfg.openaiApiKey].filter(
    (s) => typeof s === "string" && s.length > 0
  );
  for (const secret of secrets) {
    out = out.split(secret).join("[REDACTED]");
  }
  out = out.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]");
  return out;
}

function resolveStatus(cfg = {}) {
  const mode = (cfg.emailDeliveryMode || "auto").trim().toLowerCase();
  const hasResend = Boolean((cfg.resendApiKey || "").trim());
  const hasSmtp = Boolean((cfg.smtpHost || "").trim());

  if (mode === "simulated") {
    return {
      configured: false,
      mode: "simulated",
      provider: "local-log",
      from: "",
      detail: "Simulated mode forced via EMAIL_DELIVERY_MODE=simulated."
    };
  }

  if (mode === "resend") {
    if (!hasResend) {
      return {
        configured: false,
        mode: "resend",
        provider: "local-log",
        from: "",
        detail: "EMAIL_DELIVERY_MODE=resend but RESEND_API_KEY is missing; staying simulated."
      };
    }
    return {
      configured: true,
      mode: "resend",
      provider: "resend",
      from: stripCrlf(cfg.emailFrom || "onboarding@resend.dev"),
      detail: "Resend HTTPS API configured."
    };
  }

  if (mode === "smtp") {
    if (!hasSmtp) {
      return {
        configured: false,
        mode: "smtp",
        provider: "local-log",
        from: "",
        detail: "EMAIL_DELIVERY_MODE=smtp but SMTP_HOST is missing; staying simulated."
      };
    }
    const port = Number(cfg.smtpPort || 587);
    return {
      configured: true,
      mode: "smtp",
      provider: "smtp",
      from: stripCrlf(cfg.smtpFrom || cfg.emailFrom || cfg.smtpUser || "leave-orchestrator@localhost"),
      detail: `SMTP configured (${cfg.smtpHost}:${port}).`
    };
  }

  if (hasResend) {
    return {
      configured: true,
      mode: "auto",
      provider: "resend",
      from: stripCrlf(cfg.emailFrom || "onboarding@resend.dev"),
      detail: "Resend HTTPS API configured."
    };
  }

  if (hasSmtp) {
    const port = Number(cfg.smtpPort || 587);
    return {
      configured: true,
      mode: "auto",
      provider: "smtp",
      from: stripCrlf(cfg.smtpFrom || cfg.emailFrom || cfg.smtpUser || "leave-orchestrator@localhost"),
      detail: `SMTP configured (${cfg.smtpHost}:${port}).`
    };
  }

  return {
    configured: false,
    mode: "auto",
    provider: "local-log",
    from: "",
    detail: "Simulated locally (no SMTP/Resend credentials configured)"
  };
}

function buildRfc5322Payload({ from, to, subject, body }) {
  const safeFrom = stripCrlf(from);
  const safeTo = stripCrlf(to);
  const safeSubject = stripCrlf(subject);
  const normalizedBody = String(body ?? "").replace(/\r?\n/g, "\r\n");

  const rawMessage = [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    normalizedBody
  ].join("\r\n");

  const dotStuffed = rawMessage
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");

  return `${dotStuffed}\r\n.\r\n`;
}

function createSmtpSession(host, port, useImplicitTls) {
  let activeSocket = null;
  let buffer = "";
  let currentLines = [];
  const responseQueue = [];
  const waiters = [];
  let fatalError = null;

  function failAll(err) {
    if (!fatalError) fatalError = err;
    while (waiters.length > 0) {
      const w = waiters.shift();
      w.reject(err);
    }
  }

  function onData(chunk) {
    buffer += chunk.toString("utf8");
    let nlIdx;
    while ((nlIdx = buffer.indexOf("\n")) >= 0) {
      const rawLine = buffer.slice(0, nlIdx);
      buffer = buffer.slice(nlIdx + 1);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      const match = line.match(/^(\d{3})(?:([- ])(.*))?$/);
      if (match) {
        currentLines.push(line);
        if (match[2] !== "-") {
          const response = {
            code: Number(match[1]),
            lines: currentLines,
            text: currentLines.join("\n")
          };
          currentLines = [];
          if (waiters.length > 0) {
            const w = waiters.shift();
            w.resolve(response);
          } else {
            responseQueue.push(response);
          }
        }
      } else {
        currentLines.push(line);
      }
    }
  }

  function onTimeout() {
    const err = new Error(`SMTP socket timed out after ${SMTP_TIMEOUT_MS}ms`);
    if (activeSocket && !activeSocket.destroyed) {
      activeSocket.destroy(err);
    }
    failAll(err);
  }

  function onError(err) {
    if (activeSocket && !activeSocket.destroyed) {
      activeSocket.destroy();
    }
    failAll(err);
  }

  function onClose() {
    failAll(new Error("SMTP connection closed unexpectedly."));
  }

  function onEnd() {
    failAll(new Error("SMTP connection closed unexpectedly."));
  }

  function attachSocket(sock) {
    if (activeSocket) {
      activeSocket.off("data", onData);
      activeSocket.off("timeout", onTimeout);
      activeSocket.off("error", onError);
      activeSocket.off("end", onEnd);
      activeSocket.off("close", onClose);
    }
    activeSocket = sock;
    buffer = "";
    currentLines = [];
    sock.setTimeout(SMTP_TIMEOUT_MS);
    sock.on("data", onData);
    sock.on("timeout", onTimeout);
    sock.on("error", onError);
    sock.on("end", onEnd);
    sock.on("close", onClose);
  }

  function readResponse() {
    if (responseQueue.length > 0) {
      return Promise.resolve(responseQueue.shift());
    }
    if (fatalError) {
      return Promise.reject(fatalError);
    }
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  }

  function writeRaw(str) {
    return new Promise((resolve, reject) => {
      if (!activeSocket || activeSocket.destroyed || activeSocket.writableEnded) {
        return reject(new Error("SMTP socket is not writable."));
      }
      activeSocket.write(str, "utf8", (err) => {
        if (err) return reject(err);
        resolve();
      });
    });
  }

  async function command(line) {
    await writeRaw(`${line}\r\n`);
    return readResponse();
  }

  async function connect() {
    await new Promise((resolve, reject) => {
      const sock = useImplicitTls
        ? tls.connect({ host, port, servername: host }, resolve)
        : net.connect({ host, port }, resolve);
      attachSocket(sock);
      sock.once("error", reject);
    });
  }

  async function upgradeStartTls() {
    const prevSocket = activeSocket;
    prevSocket.off("data", onData);
    prevSocket.off("timeout", onTimeout);
    prevSocket.off("error", onError);
    prevSocket.off("end", onEnd);
    prevSocket.off("close", onClose);

    await new Promise((resolve, reject) => {
      const tlsSock = tls.connect({ socket: prevSocket, servername: host }, resolve);
      attachSocket(tlsSock);
      tlsSock.once("error", reject);
    });
  }

  function close() {
    if (activeSocket && !activeSocket.destroyed) {
      activeSocket.destroy();
    }
  }

  return {
    connect,
    upgradeStartTls,
    readResponse,
    command,
    writeRaw,
    close
  };
}

function parseEhloCapabilities(response) {
  const caps = [];
  for (let i = 1; i < response.lines.length; i += 1) {
    const stripped = response.lines[i].replace(/^\d{3}[- ]?/, "").trim();
    if (stripped) caps.push(stripped.toUpperCase());
  }
  return caps;
}

function assertSmtpCode(res, expectedCodes, stage) {
  if (!expectedCodes.includes(res.code)) {
    throw new Error(`SMTP ${stage} failed (${res.code}): ${res.text}`);
  }
}

async function sendViaSmtp(emailRecord, status, cfg) {
  const host = cfg.smtpHost;
  const port = Number(cfg.smtpPort || 587);
  const useImplicitTls = Boolean(cfg.smtpSecure) || port === 465;
  const session = createSmtpSession(host, port, useImplicitTls);

  try {
    await session.connect();
    const greeting = await session.readResponse();
    assertSmtpCode(greeting, [220], "greeting");

    let ehlo = await session.command("EHLO localhost");
    if (ehlo.code >= 500) {
      ehlo = await session.command("HELO localhost");
    }
    assertSmtpCode(ehlo, [250], "EHLO");

    let caps = parseEhloCapabilities(ehlo);

    if (!useImplicitTls && caps.some((c) => c === "STARTTLS" || c.startsWith("STARTTLS "))) {
      const startTlsRes = await session.command("STARTTLS");
      assertSmtpCode(startTlsRes, [220], "STARTTLS");
      await session.upgradeStartTls();
      ehlo = await session.command("EHLO localhost");
      assertSmtpCode(ehlo, [250], "post-STARTTLS EHLO");
      caps = parseEhloCapabilities(ehlo);
    }

    if (cfg.smtpUser || cfg.smtpPass) {
      const user = String(cfg.smtpUser || "");
      const pass = String(cfg.smtpPass || "");
      const authLine = caps.find((c) => c === "AUTH" || c.startsWith("AUTH ") || c.startsWith("AUTH=")) || "";
      const authMethods = authLine.replace(/^AUTH[= ]/, "").split(/\s+/).filter(Boolean);

      if (authMethods.includes("PLAIN") || !authMethods.includes("LOGIN")) {
        const token = Buffer.from(`\0${user}\0${pass}`, "utf8").toString("base64");
        const authRes = await session.command(`AUTH PLAIN ${token}`);
        assertSmtpCode(authRes, [235], "AUTH PLAIN");
      } else {
        const r1 = await session.command("AUTH LOGIN");
        assertSmtpCode(r1, [334], "AUTH LOGIN");
        const r2 = await session.command(Buffer.from(user, "utf8").toString("base64"));
        assertSmtpCode(r2, [334], "AUTH LOGIN username");
        const r3 = await session.command(Buffer.from(pass, "utf8").toString("base64"));
        assertSmtpCode(r3, [235], "AUTH LOGIN password");
      }
    }

    const envelopeFrom = extractEnvelopeAddress(status.from);
    const envelopeTo = extractEnvelopeAddress(emailRecord.to);
    if (!envelopeTo) {
      throw new Error("Recipient email address is empty.");
    }

    const mailFromRes = await session.command(`MAIL FROM:<${envelopeFrom}>`);
    assertSmtpCode(mailFromRes, [250], "MAIL FROM");

    const rcptToRes = await session.command(`RCPT TO:<${envelopeTo}>`);
    assertSmtpCode(rcptToRes, [250, 251], "RCPT TO");

    const dataRes = await session.command("DATA");
    assertSmtpCode(dataRes, [354], "DATA");

    const payload = buildRfc5322Payload({
      from: status.from,
      to: emailRecord.to,
      subject: emailRecord.subject,
      body: emailRecord.body
    });
    await session.writeRaw(payload);
    const endDataRes = await session.readResponse();
    assertSmtpCode(endDataRes, [250], "DATA end");

    await session.command("QUIT").catch(() => null);

    return {
      deliveryStatus: "sent",
      deliveryProvider: "smtp",
      deliveryDetail: `Sent via SMTP (${host}:${port})`
    };
  } catch (err) {
    return {
      deliveryStatus: "failed",
      deliveryProvider: "smtp",
      deliveryDetail: redactSecrets(err?.message || "SMTP delivery failed", cfg)
    };
  } finally {
    session.close();
  }
}

async function sendViaResend(emailRecord, status, cfg, fetchImpl) {
  try {
    const toAddr = stripCrlf(emailRecord.to);
    if (!toAddr) {
      throw new Error("Recipient email address is empty.");
    }
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.resendApiKey}`
      },
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      body: JSON.stringify({
        from: stripCrlf(status.from),
        to: [toAddr],
        subject: stripCrlf(emailRecord.subject),
        text: String(emailRecord.body ?? "")
      })
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const detail = errBody ? `Resend HTTP ${res.status}: ${errBody.slice(0, 200)}` : `Resend HTTP ${res.status}`;
      return {
        deliveryStatus: "failed",
        deliveryProvider: "resend",
        deliveryDetail: redactSecrets(detail, cfg)
      };
    }

    const data = await res.json().catch(() => ({}));
    return {
      deliveryStatus: "sent",
      deliveryProvider: "resend",
      deliveryDetail: data?.id ? `Sent via Resend (${data.id})` : "Sent via Resend"
    };
  } catch (err) {
    return {
      deliveryStatus: "failed",
      deliveryProvider: "resend",
      deliveryDetail: redactSecrets(err?.message || "Resend request failed", cfg)
    };
  }
}

/**
 * Zero-dependency optional email connector supporting Resend HTTPS API,
 * direct SMTP (node:net / node:tls), and deterministic local simulation.
 */
export function createMailer({ config, fetchImpl = globalThis.fetch } = {}) {
  const resolvedConfig = config ?? getConfig();

  function getStatus() {
    return resolveStatus(resolvedConfig);
  }

  async function sendEmail(emailRecord, { forceSimulated = false } = {}) {
    const status = getStatus();
    if (forceSimulated || !status.configured || status.provider === "local-log") {
      return {
        deliveryStatus: "simulated",
        deliveryProvider: "local-log",
        deliveryDetail: forceSimulated
          ? "Simulated for this run (sendRealEmail=false)"
          : status.detail
      };
    }

    if (status.provider === "resend") {
      return sendViaResend(emailRecord, status, resolvedConfig, fetchImpl);
    }

    if (status.provider === "smtp") {
      return sendViaSmtp(emailRecord, status, resolvedConfig);
    }

    return {
      deliveryStatus: "simulated",
      deliveryProvider: "local-log",
      deliveryDetail: status.detail
    };
  }

  return {
    getStatus,
    sendEmail
  };
}
