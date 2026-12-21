/**
 * A workflow's email body reaches the HTML escaped once (spec 080, T083, US6). The action module
 * passes the rendered body as plain text (the catalogue's `escape: "none"`), so the escaping happens
 * where the HTML is made: the generic notification template renders the body through React, which
 * escapes markup. A task title with markup therefore arrives as text, not as a tag. The Resend
 * transport is mocked; the case measures what WOULD be sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

process.env["RESEND_API_KEY"] ??= "re_test_workflow_email_escape";
process.env["APP_URL"] ??= "https://app.test";
process.env["FILE_PUBLIC_BASE_URL"] ??= "https://api.test";

const resendSendMock = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resendSendMock };
  },
}));

import { processEmailJob } from "../email.worker.js";

beforeEach(() => {
  resendSendMock.mockReset().mockResolvedValue({ data: { id: "re_workflow_1" }, error: null });
});

describe("a workflow email's HTML body", () => {
  it("a task title with markup arrives escaped in the HTML body, and the body keeps its text", async () => {
    const result = await processEmailJob({
      type: "workflow_email",
      to: "reader-escape@example.com",
      title: "Update",
      body: "Task <b>x</b> & more",
    });

    expect(result.sent).toBe(true);
    const call = resendSendMock.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
    if (call === undefined) throw new Error("the email was not sent");
    const html = String(call["html"]);
    expect(html).toContain("Task &lt;b&gt;x&lt;/b&gt; &amp; more");
    expect(html).not.toContain("<b>x</b>");
  });
});
