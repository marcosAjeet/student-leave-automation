import assert from "node:assert/strict";
import net from "node:net";
import { afterEach, describe, it } from "node:test";
import { analyzeLeaveRequest, testLlmConnection } from "../src/agent.js";
import { createMailer } from "../src/mailer.js";

const cleanups = [];

function makeBaseConfig(overrides = {}) {
  return {
    port: 0,
    geminiApiKey: "",
    geminiModel: "gemini-2.5-flash",
    openaiApiKey: "",
    openaiModel: "gpt-4o-mini",
    emailDeliveryMode: "auto",
    resendApiKey: "",
    emailFrom: "",
    smtpHost: "",
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: "",
    smtpPass: "",
    smtpFrom: "",
    ...overrides
  };
}

async function startMockSmtpServer({ failRcpt = false } = {}) {
  const transcript = [];
  let dataPayload = "";

  const server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    let authLoginStep = 0;

    socket.write("220 localhost ESMTP MockServer\r\n");

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");

      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf("\r\n.\r\n");
          if (endIdx === -1) break;
          dataPayload = buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          socket.write("250 2.0.0 Ok: queued\r\n");
          continue;
        }

        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        transcript.push(line);

        if (authLoginStep === 1) {
          authLoginStep = 2;
          socket.write("334 UGFzc3dvcmQ6\r\n");
          continue;
        }
        if (authLoginStep === 2) {
          authLoginStep = 0;
          socket.write("235 2.7.0 Authentication successful\r\n");
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO ")) {
          socket.write("250-localhost\r\n250-SIZE 10240000\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (upper.startsWith("HELO ")) {
          socket.write("250 localhost\r\n");
        } else if (upper.startsWith("AUTH PLAIN")) {
          socket.write("235 2.7.0 Authentication successful\r\n");
        } else if (upper.startsWith("AUTH LOGIN")) {
          authLoginStep = 1;
          socket.write("334 VXNlcm5hbWU6\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          socket.write("250 2.1.0 Ok\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          if (failRcpt) {
            socket.write("550 5.1.1 Mailbox unavailable\r\n");
          } else {
            socket.write("250 2.1.5 Ok\r\n");
          }
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("500 5.5.2 Command unrecognized\r\n");
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      })
  );

  return {
    port,
    getTranscript: () => transcript,
    getDataPayload: () => dataPayload
  };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    await fn();
  }
});

describe("R6 createMailer offline, Resend, and SMTP transport", () => {
  it("stays simulated when unconfigured, in simulated mode, or with forceSimulated=true without leaking secrets", async () => {
    const unconfigured = createMailer({ config: makeBaseConfig() });
    const unconfStatus = unconfigured.getStatus();
    assert.equal(unconfStatus.configured, false);
    assert.equal(unconfStatus.provider, "local-log");

    const simResult = await unconfigured.sendEmail({
      to: "student@college.edu",
      subject: "Test",
      body: "Hello"
    });
    assert.equal(simResult.deliveryStatus, "simulated");
    assert.equal(simResult.deliveryProvider, "local-log");

    const forcedSimConfig = makeBaseConfig({
      emailDeliveryMode: "simulated",
      resendApiKey: "re_secret_do_not_expose",
      smtpHost: "smtp.example.com",
      smtpPass: "smtp_secret_do_not_expose"
    });
    const simulatedMode = createMailer({ config: forcedSimConfig });
    const statusJson = JSON.stringify(simulatedMode.getStatus());
    assert.equal(statusJson.includes("re_secret_do_not_expose"), false);
    assert.equal(statusJson.includes("smtp_secret_do_not_expose"), false);
    assert.equal(simulatedMode.getStatus().configured, false);

    const modeRes = await simulatedMode.sendEmail({
      to: "student@college.edu",
      subject: "Test",
      body: "Hello"
    });
    assert.equal(modeRes.deliveryStatus, "simulated");

    let fetchCalled = false;
    const resendMailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "resend",
        resendApiKey: "re_secret_123",
        emailFrom: "leave@college.edu"
      }),
      fetchImpl: async () => {
        fetchCalled = true;
        return { ok: true, json: async () => ({ id: "msg_1" }) };
      }
    });
    const forcedRes = await resendMailer.sendEmail(
      { to: "student@college.edu", subject: "Opt-out", body: "Body" },
      { forceSimulated: true }
    );
    assert.equal(fetchCalled, false);
    assert.equal(forcedRes.deliveryStatus, "simulated");
  });

  it("sends via Resend fetch on success and handles HTTP/network failures gracefully", async () => {
    const calls = [];
    const okMailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "resend",
        resendApiKey: "re_test_secret_key",
        emailFrom: "Leave Desk <leave@college.edu>"
      }),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          async json() {
            return { id: "resend_msg_99" };
          }
        };
      }
    });

    assert.equal(okMailer.getStatus().configured, true);
    assert.equal(okMailer.getStatus().provider, "resend");

    const okRes = await okMailer.sendEmail({
      to: "student@college.edu",
      subject: "Leave Approved",
      body: "Your leave is approved."
    });
    assert.equal(okRes.deliveryStatus, "sent");
    assert.equal(okRes.deliveryProvider, "resend");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.resend.com/emails");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Bearer re_test_secret_key");
    const sentBody = JSON.parse(calls[0].init.body);
    assert.equal(sentBody.from, "Leave Desk <leave@college.edu>");
    assert.deepEqual(
      Array.isArray(sentBody.to) ? sentBody.to : [sentBody.to],
      ["student@college.edu"]
    );
    assert.equal(sentBody.subject, "Leave Approved");

    // HTTP error failure
    const errMailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "resend",
        resendApiKey: "re_test_secret_key",
        emailFrom: "leave@college.edu"
      }),
      fetchImpl: async () => ({
        ok: false,
        status: 422,
        async text() {
          return JSON.stringify({ message: "Invalid recipient" });
        }
      })
    });

    const failRes = await errMailer.sendEmail({
      to: "bad@college.edu",
      subject: "Test",
      body: "Body"
    });
    assert.equal(failRes.deliveryStatus, "failed");
    assert.equal(failRes.deliveryProvider, "resend");
    assert.equal((failRes.deliveryDetail || "").includes("re_test_secret_key"), false);
  });

  it("performs real local node:net SMTP handshake with multi-line EHLO, dot-stuffing, and CRLF sanitization", async () => {
    const smtp = await startMockSmtpServer();
    const secretPass = "smtp-pass-secret-999";
    const mailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "smtp",
        smtpHost: "127.0.0.1",
        smtpPort: smtp.port,
        smtpSecure: false,
        smtpUser: "leave-bot",
        smtpPass: secretPass,
        smtpFrom: "leave@college.edu\r\nX-From-Inject: bad"
      })
    });

    assert.equal(mailer.getStatus().configured, true);
    assert.equal(mailer.getStatus().provider, "smtp");
    assert.equal(JSON.stringify(mailer.getStatus()).includes(secretPass), false);

    const res = await mailer.sendEmail({
      to: "aarav@college.edu\r\nBcc: attacker@evil.com",
      subject: "Leave Approved\r\nX-Injected: yes",
      body: "Hello Aarav,\n.dot-started line\n.\nDone."
    });

    assert.equal(res.deliveryStatus, "sent");
    assert.equal(res.deliveryProvider, "smtp");

    const transcript = smtp.getTranscript();
    assert.ok(transcript.some((line) => line.startsWith("EHLO ")));
    assert.ok(transcript.some((line) => line.startsWith("MAIL FROM:<leave@college.edu")));
    assert.ok(transcript.some((line) => line.startsWith("RCPT TO:<aarav@college.edu")));
    assert.ok(transcript.includes("DATA"));
    assert.ok(transcript.includes("QUIT"));

    // CRLF injection stripped from envelope and headers (no separate command or header lines injected)
    assert.equal(
      transcript.some((line) => /^(Bcc|X-Injected|X-From-Inject):/i.test(line)),
      false
    );

    const wireData = smtp.getDataPayload();
    assert.ok(wireData.includes("\r\n"), "Expected CRLF line endings in SMTP DATA");
    assert.equal(/^Bcc:/im.test(wireData), false);
    assert.equal(/^X-Injected:/im.test(wireData), false);
    assert.equal(/^X-From-Inject:/im.test(wireData), false);

    // RFC-5321 dot-stuffing for lines starting with '.'
    assert.ok(wireData.includes("\r\n..dot-started line\r\n"));
    assert.ok(wireData.includes("\r\n..\r\n"));
  });

  it("returns failed status on SMTP 550 error without throwing or exposing smtpPass", async () => {
    const smtp = await startMockSmtpServer({ failRcpt: true });
    const secretPass = "smtp-pass-secret-777";
    const mailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "smtp",
        smtpHost: "127.0.0.1",
        smtpPort: smtp.port,
        smtpSecure: false,
        smtpUser: "leave-bot",
        smtpPass: secretPass,
        smtpFrom: "leave@college.edu"
      })
    });

    const res = await mailer.sendEmail({
      to: "missing@college.edu",
      subject: "Test",
      body: "Hello"
    });

    assert.equal(res.deliveryStatus, "failed");
    assert.equal(res.deliveryProvider, "smtp");
    assert.match(res.deliveryDetail, /550/);
    assert.equal(res.deliveryDetail.includes(secretPass), false);
  });

  it("regression: CRLF injection with angle-bracket RCPT TO does not hijack SMTP envelope recipient", async () => {
    const smtp = await startMockSmtpServer();
    const mailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "smtp",
        smtpHost: "127.0.0.1",
        smtpPort: smtp.port,
        smtpSecure: false,
        smtpFrom: "leave@college.edu"
      })
    });

    await mailer.sendEmail({
      to: "aarav@college.edu\r\nRCPT TO:<attacker@evil.com>",
      subject: "Test",
      body: "Hello"
    });

    const transcript = smtp.getTranscript();
    const rcptLines = transcript.filter((line) => line.startsWith("RCPT TO:"));
    assert.equal(
      rcptLines.some((line) => line.includes("attacker@evil.com")),
      false,
      `Envelope recipient hijacked to attacker: ${JSON.stringify(rcptLines)}`
    );
  });

  it("regression: SMTP server closing socket cleanly (TCP FIN) between commands fails promptly without hanging", async () => {
    const server = net.createServer((socket) => {
      socket.write("220 localhost ESMTP Mock\r\n");
      let buf = "";
      let responded = false;
      socket.on("data", (chunk) => {
        if (responded || socket.writableEnded) return;
        buf += chunk.toString("utf8");
        if (buf.includes("\r\n")) {
          responded = true;
          buf = "";
          // Reply to EHLO and immediately send TCP FIN before next command response
          socket.write("250 localhost\r\n", () => {
            if (!socket.writableEnded) socket.end();
          });
        }
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    cleanups.push(
      () =>
        new Promise((resolve) => {
          server.close(() => resolve());
        })
    );

    const mailer = createMailer({
      config: makeBaseConfig({
        emailDeliveryMode: "smtp",
        smtpHost: "127.0.0.1",
        smtpPort: port,
        smtpSecure: false,
        smtpFrom: "leave@college.edu"
      })
    });

    const startedAt = Date.now();
    const res = await mailer.sendEmail({
      to: "aarav@college.edu",
      subject: "FIN test",
      body: "Hello"
    });
    const elapsedMs = Date.now() - startedAt;

    assert.equal(res.deliveryStatus, "failed");
    assert.equal(res.deliveryProvider, "smtp");
    assert.ok(elapsedMs < 2000, `Expected prompt failure on TCP FIN, took ${elapsedMs}ms`);
  });
});

describe("R6 agent secret redaction", () => {
  it("strips ?key= secrets from testLlmConnection fallback errors", async () => {
    const secretKey = "AIza-SECRET-IN-URL-123";
    const result = await testLlmConnection({
      config: makeBaseConfig({ geminiApiKey: secretKey }),
      analyzer: async () => ({
        category: "medical",
        isUnclear: false,
        isSensitive: false,
        confidence: 0.85,
        facultySummary: "Fallback",
        studentExplanation: "Fallback",
        provider: "local-nlp",
        fallbackReason: `fetch failed for https://generativelanguage.googleapis.com/v1beta?key=${secretKey}`
      })
    });

    assert.equal(result.ok, false);
    assert.equal(result.configured, true);
    assert.equal(JSON.stringify(result).includes(secretKey), false);
  });

  it("analyzeLeaveRequest falls back cleanly without exposing keys", async () => {
    const res = await analyzeLeaveRequest(
      {
        studentName: "Aarav",
        leaveReason: "High fever and doctor advised rest",
        daysRequested: 2,
        attendancePct: 88,
        leaveDaysUsed: 2
      },
      { forceLocal: true, config: makeBaseConfig() }
    );
    assert.equal(res.provider, "local-nlp");
    assert.equal(res.category, "medical");
  });
});
