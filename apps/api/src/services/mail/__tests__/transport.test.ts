import { createServer, type Server } from "node:net";
import { UnrecoverableError } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resendSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({ Resend: class { emails = { send: resendSend }; } }));

import { mailNeeds, sendMail } from "../transport.js";

/** Speaks as much SMTP as nodemailer needs, and keeps what it was told. */
let server: Server;
let said: string[];
let answers: { login?: string; data?: string; extensions?: string[] };

beforeEach(async () => {
  said = [];
  answers = {};
  resendSend.mockReset().mockResolvedValue({ data: { id: "re_1" }, error: null });
  server = createServer((socket) => {
    let body: string | null = null;
    let credentials = 0;
    const say = (text: string) => socket.write(`${text}\r\n`);
    say("220 ready");
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().replace(/\r\n$/, "").split("\r\n")) {
        if (body !== null) {
          if (line !== ".") body += `${line}\n`;
          else {
            said.push(body);
            body = null;
            say(answers.data ?? "250 stored");
          }
        } else if (credentials > 0) {
          said.push(Buffer.from(line, "base64").toString());
          say(--credentials === 1 ? "334 UGFzc3dvcmQ6" : (answers.login ?? "235 welcome"));
        } else if (line) {
          said.push(line);
          if (line.startsWith("EHLO")) say(["250-test", ...(answers.extensions ?? []).map((e) => `250-${e}`), "250 OK"].join("\r\n"));
          else if (line === "AUTH LOGIN") (credentials = 2), say("334 VXNlcm5hbWU6");
          else if (line === "DATA") (body = ""), say("354 go on");
          else if (line === "STARTTLS") say("454 no TLS today");
          else say("250 OK");
        }
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  vi.stubEnv("SMTP_HOST", "127.0.0.1");
  vi.stubEnv("SMTP_PORT", String(typeof address === "object" ? address?.port : ""));
  vi.stubEnv("SMTP_SECURE", "none");
  vi.stubEnv("SMTP_USER", "");
  vi.stubEnv("EMAIL_FROM", "Sender <sender@example.test>");
  vi.stubEnv("RESEND_API_KEY", "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((done) => server.close(done));
});

const mail = { to: ["one@example.test", "two@example.test"], subject: "تحديث المشروع", html: "<p>Hello</p>" };

describe("SMTP", () => {
  it("delivers to everybody, with sender, reply address and headers", async () => {
    await sendMail({ ...mail, replyTo: "asker@example.test", headers: { "List-Unsubscribe": "<https://example.test/u>" } });
    expect(said).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^MAIL FROM:<sender@example\.test>/),
        expect.stringMatching(/^RCPT TO:<one@/),
        expect.stringMatching(/^RCPT TO:<two@/),
      ]),
    );
    const body = said.find((text) => text.includes("Hello"));
    expect(body).toMatch(/Subject: =\?UTF-8\?/);
    expect(body).toContain("Reply-To: asker@example.test");
    expect(body).toContain("List-Unsubscribe: <https://example.test/u>");
  });

  it("signs in with the method the server offers", async () => {
    answers.extensions = ["AUTH LOGIN"];
    vi.stubEnv("SMTP_USER", "person");
    vi.stubEnv("SMTP_PASSWORD", " with spaces ");
    await sendMail(mail);
    expect(said).toEqual(expect.arrayContaining(["AUTH LOGIN", "person", " with spaces "]));
  });

  it("a wrong password is final, and is not in the message", async () => {
    answers = { extensions: ["AUTH LOGIN"], login: "535 no" };
    vi.stubEnv("SMTP_USER", "person");
    vi.stubEnv("SMTP_PASSWORD", "hunter22");
    const err = await sendMail(mail).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnrecoverableError);
    expect(String(err)).not.toContain("hunter22");
  });

  it("sends nothing in the clear unless SMTP_SECURE=none says so", async () => {
    vi.stubEnv("SMTP_SECURE", "");
    await expect(sendMail(mail)).rejects.toThrow(/SMTP/);
    expect(said.join("\n")).not.toMatch(/MAIL FROM|AUTH/);
  });

  it.each([
    ["550 unknown person", true],
    ["451 try later", false],
  ])("%s: final = %s", async (answer, final) => {
    answers.data = answer;
    const err = await sendMail(mail).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err instanceof UnrecoverableError).toBe(final);
  });
});

describe("Resend", () => {
  beforeEach(() => {
    vi.stubEnv("SMTP_HOST", "");
    vi.stubEnv("RESEND_API_KEY", "re_test");
  });

  it("is used without SMTP_HOST", async () => {
    expect(await sendMail(mail)).toBe("re_1");
    expect(resendSend).toHaveBeenCalledWith({ from: "Sender <sender@example.test>", ...mail });
    expect(said).toEqual([]);
  });

  it("an error is tried again, also one of their servers", async () => {
    resendSend.mockResolvedValue({ data: null, error: { message: "down", statusCode: 503 } });
    const err = await sendMail(mail).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
  });
});

describe("what is missing", () => {
  it.each([
    [{ SMTP_HOST: "", RESEND_API_KEY: "" }, "SMTP_HOST and EMAIL_FROM, or RESEND_API_KEY"],
    [{ SMTP_HOST: "mail.example.test", EMAIL_FROM: "" }, "EMAIL_FROM"],
    [{ SMTP_HOST: "mail.example.test" }, null],
    [{ SMTP_HOST: "", EMAIL_FROM: "", RESEND_API_KEY: "re_1" }, null],
  ])("%j: %s", (env, needs) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(mailNeeds()).toBe(needs);
  });
});
