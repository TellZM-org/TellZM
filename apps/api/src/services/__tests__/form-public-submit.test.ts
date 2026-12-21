// 073 — public (anonymous) platform Form submission service regression tests.
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

vi.mock("../workflow/events.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workflow/events.js")>()),
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

vi.mock("../notification.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../notification.service.js")>();
  return { ...actual, createNotification: vi.fn(actual.createNotification) };
});

const { verifyCaptchaMock } = vi.hoisted(() => ({
  verifyCaptchaMock: vi.fn(async () => ({ ok: true, required: false })),
}));

vi.mock("../base/workspace-captcha.service.js", () => ({
  verifyCaptcha: verifyCaptchaMock,
  resolvePublicCaptcha: vi.fn(async () => null),
}));

import { prisma, resetDb } from "../../__tests__/setup.js";
import { PUBLIC_FORM_HONEYPOT_FIELD_KEY } from "@axon/shared-types";
import {
  loadPublicFormByToken,
  submitPublicForm,
} from "../form.service.js";
import type { QuotaRedis } from "../data-table-api/daily-write-quota.js";
import type { FormLockRedis } from "../base/public-form-hardening.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  userId: string;
  workspaceId: string;
  tableId: string;
  titleFieldId: string;
  emailFieldId: string;
};

type PublicFormOpts = {
  token?: string;
  status?: string;
  publicEnabled?: boolean;
  fields?: Array<{
    key: string;
    type: string;
    label: string;
    required?: boolean;
    hidden?: boolean;
  }>;
  settings?: Record<string, unknown>;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Owner", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "backing", createdById: user.id, updatedAt: new Date() },
  });
  const titleField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const emailField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Email", type: "text", config: EMPTY, position: 1, isPrimary: false },
  });
  return {
    userId: user.id,
    workspaceId: ws.id,
    tableId: table.id,
    titleFieldId: titleField.id,
    emailFieldId: emailField.id,
  };
}

const defaultFields = (fx: Fx) => [
  { key: "title", type: "text", label: "Title", required: true },
  { key: "email", type: "email", label: "Email", required: false },
];

const defaultMappings = (fx: Fx) => [
  { formFieldKey: "title", targetFieldId: fx.titleFieldId },
  { formFieldKey: "email", targetFieldId: fx.emailFieldId },
];

async function makePublicForm(fx: Fx, opts: PublicFormOpts = {}): Promise<{ formId: string; token: string }> {
  const token = opts.token ?? `tok_${rnd()}${rnd()}`;
  const fields = opts.fields ?? defaultFields(fx);
  const form = await prisma.form.create({
    data: {
      workspaceId: fx.workspaceId,
      slug: `form-${rnd()}`,
      name: "Public Form",
      status: opts.status ?? "published",
      tableId: fx.tableId,
      fields: fields as Prisma.InputJsonValue,
      fieldMappings: defaultMappings(fx) as Prisma.InputJsonValue,
      settings: (opts.settings ?? {}) as Prisma.InputJsonValue,
      publicToken: token,
      publicEnabled: opts.publicEnabled ?? true,
      publishedAt: (opts.status ?? "published") === "published" ? new Date() : null,
      createdById: fx.userId,
      updatedAt: new Date(),
    },
  });
  return { formId: form.id, token };
}

function makeFakeRedis(): QuotaRedis & { keys: Map<string, number> } {
  const keys = new Map<string, number>();
  return {
    keys,
    async incr(key: string) {
      const next = (keys.get(key) ?? 0) + 1;
      keys.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async decr(key: string) {
      const next = (keys.get(key) ?? 0) - 1;
      keys.set(key, next);
      return next;
    },
  };
}

type LockRedis = QuotaRedis & FormLockRedis;

describe("073 submitPublicForm — happy path", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockReset();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("creates BaseRecord + FormSubmission and returns created outcome", async () => {
    const { formId, token } = await makePublicForm(fx);
    const r = await submitPublicForm(prisma, token, { title: "Hello", email: "a@b.com" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    expect(r.data).toEqual({
      outcome: "created",
      recordId: expect.any(String),
      submissionId: expect.any(String),
    });

    const record = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect(record?.createdById).toBe(fx.userId);
    expect(record?.sourceType).toBe("public_form");
    expect(record?.sourceEntityId).toBe(formId);
    expect((record?.values as Record<string, unknown>)[fx.titleFieldId]).toBe("Hello");
    expect((record?.values as Record<string, unknown>)[fx.emailFieldId]).toBe("a@b.com");

    const submission = await prisma.formSubmission.findFirst({ where: { id: r.data.submissionId } });
    expect(submission?.submitterId).toBeNull();
    expect(submission?.sourceType).toBe("public_form");
    expect(submission?.resultRecordId).toBe(r.data.recordId);
    expect(submission?.status).toBe("pending");
  });
});

describe("073 submitPublicForm — honeypot", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("discards spam without creating records", async () => {
    const { token } = await makePublicForm(fx);
    const beforeRecords = await prisma.baseRecord.count({ where: { tableId: fx.tableId } });
    const beforeSubs = await prisma.formSubmission.count();

    const r = await submitPublicForm(prisma, token, {
      title: "bot",
      [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: "http://evil.example",
    });

    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.data.outcome).toBe("discarded");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(beforeRecords);
    expect(await prisma.formSubmission.count()).toBe(beforeSubs);
  });
});

describe("073 submitPublicForm — CAPTCHA", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockReset();
  });

  it("returns CAPTCHA_FAILED when required and token missing/invalid", async () => {
    const { token } = await makePublicForm(fx);
    verifyCaptchaMock.mockResolvedValue({ ok: false, required: true });

    const r = await submitPublicForm(prisma, token, { title: "blocked" });
    expect(r).toEqual({
      error: "CAPTCHA_FAILED",
      message: "CAPTCHA verification failed",
    });
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(0);
  });
});

describe("073 submitPublicForm — field scope", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("rejects unknown field keys", async () => {
    const { token } = await makePublicForm(fx);
    const r = await submitPublicForm(prisma, token, { title: "ok", sneaky: "nope" });
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
  });

  it("rejects blocked field types and omits them from loadPublicFormByToken", async () => {
    const blockedFields = [
      { key: "title", type: "text", label: "Title", required: true },
      { key: "attach", type: "attachment", label: "File" },
      { key: "approve", type: "approval", label: "Approval" },
      { key: "lookup", type: "lookup", label: "Lookup" },
    ];
    const { token } = await makePublicForm(fx, { fields: blockedFields });

    const loaded = await loadPublicFormByToken(prisma, token);
    if ("error" in loaded) throw new Error("expected schema");
    expect(loaded.data.fields.map((f) => f.key)).toEqual(["title"]);

    const before = await prisma.baseRecord.count({ where: { tableId: fx.tableId } });
    const attach = await submitPublicForm(prisma, token, { title: "x", attach: "evil" });
    expect("error" in attach && attach.error).toBe("UNKNOWN_FIELD");

    const approve = await submitPublicForm(prisma, token, { title: "x", approve: true });
    expect("error" in approve && approve.error).toBe("UNKNOWN_FIELD");

    const lookup = await submitPublicForm(prisma, token, { title: "x", lookup: "rec1" });
    expect("error" in lookup && lookup.error).toBe("UNKNOWN_FIELD");

    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(before);
  });
});

describe("073 submitPublicForm — validation and availability", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("returns VALIDATION when a required field is missing", async () => {
    const { token } = await makePublicForm(fx);
    const r = await submitPublicForm(prisma, token, { email: "a@b.com" });
    expect("error" in r && r.error).toBe("VALIDATION");
  });

  it("returns FORM_NOT_AVAILABLE for disabled, unpublished, or unknown token", async () => {
    const disabled = await makePublicForm(fx, { publicEnabled: false });
    const disabledR = await submitPublicForm(prisma, disabled.token, { title: "x" });
    expect("error" in disabledR && disabledR.error).toBe("FORM_NOT_AVAILABLE");

    const draft = await makePublicForm(fx, { status: "draft", publicEnabled: true });
    const draftR = await submitPublicForm(prisma, draft.token, { title: "x" });
    expect("error" in draftR && draftR.error).toBe("FORM_NOT_AVAILABLE");

    const bad = await submitPublicForm(prisma, "not-a-real-token", { title: "x" });
    expect("error" in bad && bad.error).toBe("FORM_NOT_AVAILABLE");
  });
});

describe("073 submitPublicForm — daily quota", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("refuses the (N+1)th new submission when quota is N", async () => {
    const redis = makeFakeRedis();
    const { token } = await makePublicForm(fx, { settings: { publicDailySubmissionQuota: 2 } });

    const first = await submitPublicForm(prisma, token, { title: "one" }, { redis });
    const second = await submitPublicForm(prisma, token, { title: "two" }, { redis });
    expect("error" in first).toBe(false);
    expect("error" in second).toBe(false);

    const third = await submitPublicForm(prisma, token, { title: "three" }, { redis });
    expect("error" in third && third.error).toBe("FORM_SUBMISSION_QUOTA_EXCEEDED");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(2);
  });

  it("fails open when Redis throws during quota check", async () => {
    const redis: QuotaRedis = {
      incr: async () => {
        throw new Error("ECONNREFUSED");
      },
      expire: async () => 1,
      decr: async () => 0,
    };
    const { token } = await makePublicForm(fx, { settings: { publicDailySubmissionQuota: 1 } });
    const r = await submitPublicForm(prisma, token, { title: "still lands" }, { redis });
    expect("error" in r).toBe(false);
  });
});

describe("073 submitPublicForm — identifier dedup", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    verifyCaptchaMock.mockResolvedValue({ ok: true, required: false });
  });

  it("returns DUPLICATE_SUBMISSION when reject policy matches a prior record", async () => {
    const { formId, token } = await makePublicForm(fx, {
      settings: { publicIdentifierFieldKey: "email", publicRepeatPolicy: "reject" },
    });

    const first = await submitPublicForm(prisma, token, { title: "one", email: "dup@example.com" });
    if ("error" in first) throw new Error("expected first success");

    const second = await submitPublicForm(prisma, token, { title: "two", email: "dup@example.com" });
    expect("error" in second && second.error).toBe("DUPLICATE_SUBMISSION");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId, deletedAt: null } })).toBe(1);

    const row = await prisma.baseRecord.findFirst({ where: { id: first.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleFieldId]).toBe("one");
    expect(row?.sourceEntityId).toBe(formId);
  });

  it("returns SUBMISSION_BUSY when the identifier lock cannot be acquired", async () => {
    const busyRedis: QuotaRedis & FormLockRedis = {
      incr: async () => 1,
      expire: async () => 1,
      decr: async () => 0,
      set: async () => null,
      get: async () => null,
      del: async () => 1,
    };
    const { token } = await makePublicForm(fx, {
      settings: { publicIdentifierFieldKey: "email", publicRepeatPolicy: "reject" },
    });

    const r = await submitPublicForm(
      prisma,
      token,
      { title: "x", email: "busy@example.com" },
      { redis: busyRedis },
    );
    expect("error" in r && r.error).toBe("SUBMISSION_BUSY");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(0);
  });
});
