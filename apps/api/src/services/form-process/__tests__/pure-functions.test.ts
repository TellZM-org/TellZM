/**
 * Pure-function unit tests for the riskiest engine helpers — the ones
 * where a silent bug corrupts instance data without crashing.
 *
 * "This catches X" descriptions per test in the inline comment above each
 * `it(...)` block. If a test ever passes against a deliberately-broken
 * function (logic deleted), it's vacuous and should be removed.
 *
 * Most tests are pure JS — no DB. resolveOwner needs DB lookups (for users,
 * roles, role-members) so its tests sit in this file too and use the same
 * resetDb/setup machinery.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  extractFieldRefs, renderNameTemplate,
  renderNameParts, extractNamePartsRefs,
  type NameRenderContext,
} from "../../../lib/name-template.js";
import type { NameTemplateConfig } from "@axon/shared-types";
import { evaluateRule, KNOWN_OPERATORS } from "../../../lib/form-conditions.js";
import { evaluateEdgeCondition } from "../dag-condition.js";
import { resolveOwner } from "../engine.service.js";
import type { FormProcessNodeDef } from "@axon/shared-types";

// ─── extractFieldRefs ───────────────────────────────────────────

describe("extractFieldRefs", () => {
  // Catches: regression on the {{key}} parser. The validator and the renderer
  // both depend on this returning every distinct ref in document order.
  // Specifically guards against drifting to character-class regex that loses
  // dotted paths or whitespace tolerance.
  it("returns top-level + dotted refs in order, dedup'd, and tolerates whitespace", () => {
    const tpl = "{{activity_name}} — {{ department.owner }} — {{activity_name}}";
    expect(extractFieldRefs(tpl)).toEqual(["activity_name", "department.owner"]);
  });

  // Catches: null/undefined input crashing the renderer. Templates are
  // schema-optional; the engine calls this with possibly-null values.
  it("returns [] for empty/null/undefined input", () => {
    expect(extractFieldRefs(null)).toEqual([]);
    expect(extractFieldRefs(undefined)).toEqual([]);
    expect(extractFieldRefs("")).toEqual([]);
    expect(extractFieldRefs("no refs at all")).toEqual([]);
  });
});

// ─── renderNameTemplate ─────────────────────────────────────────

describe("renderNameTemplate", () => {
  // Catches: the substitution stops working. Engine uses this to write
  // master-record names; if it just returned the template literal, every
  // master record would be opaque "{{activity_name}}" strings.
  it("substitutes a flat values map into the template", () => {
    const out = renderNameTemplate("{{name}} — {{dept}}", { name: "Holiday Promo", dept: "Beauty" });
    expect(out).toBe("Holiday Promo — Beauty");
  });

  // Catches: missing values producing ragged "Foo —  — Bar" output. The
  // collapse heuristic squeezes empty separator runs. Without it, master
  // names look broken to operators staring at the table list.
  it("collapses empty separator runs when a field is missing", () => {
    const out = renderNameTemplate("{{a}} — {{b}} — {{c}}", { a: "Foo", c: "Bar" });
    expect(out).toBe("Foo — Bar");
  });

  // Catches: dotted-path resolver regression. Trigger submissions can be
  // shaped { dept: { name: "..." } } when fields are nested objects.
  it("resolves dotted paths into nested values", () => {
    const out = renderNameTemplate("{{root.deep.value}}", { root: { deep: { value: "hi" } } });
    expect(out).toBe("hi");
  });
});

// ─── renderNameParts ────────────────────────────────────────────

describe("renderNameParts", () => {
  const emptyCtx: NameRenderContext = { trigger: {}, stages: {}, project: null, checklist: {} };

  // Catches: trigger-only happy path regressing. Most templates start here —
  // pick 1..N trigger form fields, join with the default em-dash separator.
  it("trigger-only happy path with default em-dash separator", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: false,
      parts: [
        { source: "trigger", fieldKey: "name" },
        { source: "trigger", fieldKey: "dept" },
      ],
    };
    const out = renderNameParts(cfg, "My Template", {
      ...emptyCtx,
      trigger: { name: "Holiday Promo", dept: "Beauty" },
    });
    expect(out).toBe("Holiday Promo — Beauty");
  });

  // Catches: prependTemplateName flag flipping. Authors use this so every
  // instance carries the template name as a prefix for table scanning.
  it("prepends the template name when configured, with stage refs that resolve and one that doesn't", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: true,
      parts: [
        { source: "trigger", fieldKey: "title" },
        { source: "stage", stageId: "review", fieldKey: "verdict" },
        { source: "stage", stageId: "approval", fieldKey: "decision" }, // missing → drop
      ],
    };
    const out = renderNameParts(cfg, "Change Request", {
      ...emptyCtx,
      trigger: { title: "Migrate to PG16" },
      stages: { review: { verdict: "Approved" } },
    });
    expect(out).toBe("Change Request — Migrate to PG16 — Approved");
  });

  // Catches: project source not resolving. Spawned-project names give ops a
  // reliable handle when a flow runs into a clone they spawned.
  it("renders project.name + project.slug from the project context", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: false,
      parts: [
        { source: "project", field: "name" },
        { source: "project", field: "slug" },
      ],
    };
    const out = renderNameParts(cfg, "ignored", {
      ...emptyCtx,
      project: { name: "Holiday Promo Q4", slug: "holiday-promo-q4" },
    });
    expect(out).toBe("Holiday Promo Q4 — holiday-promo-q4");
  });

  // Catches: empty parts + prependTemplateName=false producing a stale "" or
  // template-name string. Engine must return null so the legacy nameTemplate
  // path picks up the fallback render.
  it("empty parts returns null when prependTemplateName is false (engine falls back to nameTemplate)", () => {
    const cfg: NameTemplateConfig = { prependTemplateName: false, parts: [] };
    expect(renderNameParts(cfg, "Tpl", emptyCtx)).toBe(null);
  });

  // Catches: empty parts + prependTemplateName=true regressing — author opted
  // into "just the template name" and the engine must still return it instead
  // of dropping back to the legacy path.
  it("empty parts returns the template name when prependTemplateName is true", () => {
    const cfg: NameTemplateConfig = { prependTemplateName: true, parts: [] };
    expect(renderNameParts(cfg, "My Tpl", emptyCtx)).toBe("My Tpl");
  });

  // Catches: all-unresolved parts producing an empty/ragged string instead
  // of null. Specifically — every ref drops out because nothing is filled in,
  // so the engine should fall back to the legacy path.
  it("all-unresolved parts returns null", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: false,
      parts: [
        { source: "stage", stageId: "later", fieldKey: "x" },
        { source: "checklist", itemKey: "item-missing" },
      ],
    };
    expect(renderNameParts(cfg, "Tpl", emptyCtx)).toBe(null);
  });

  // Catches: checklist source not resolving by item id. The engine keys
  // checklistCtx by ProcessChecklistItem.id (stable under renames), and the
  // picker stores ids — both halves of the contract must agree.
  it("renderNameParts: checklist source keyed by item id resolves to status", () => {
    const config: NameTemplateConfig = {
      prependTemplateName: false,
      parts: [{ source: "checklist", itemKey: "item-123" }],
    };
    const ctx: NameRenderContext = {
      trigger: {}, stages: {}, project: null,
      checklist: { "item-123": "completed" },
    };
    expect(renderNameParts(config, "Template", ctx)).toBe("completed");
  });

  // Catches: idempotency regression. Re-rendering with the same context must
  // produce the same string — the engine relies on this to skip the write
  // when nothing changed (avoids noisy update events).
  it("idempotent: same ctx + same config produces the same output", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: true,
      parts: [{ source: "trigger", fieldKey: "name" }],
    };
    const ctx: NameRenderContext = { ...emptyCtx, trigger: { name: "X" } };
    expect(renderNameParts(cfg, "Tpl", ctx)).toBe(renderNameParts(cfg, "Tpl", ctx));
  });

  // Catches: null/undefined config crashing the renderer instead of returning
  // null so the engine can fall back cleanly to nameTemplate.
  it("null/undefined config returns null", () => {
    expect(renderNameParts(null, "Tpl", emptyCtx)).toBe(null);
    expect(renderNameParts(undefined, "Tpl", emptyCtx)).toBe(null);
  });

  // Catches: custom separator regressing. The default is " — " but the type
  // surfaces an override; engine must honor it when set.
  it("uses a custom separator when provided", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: false,
      parts: [
        { source: "trigger", fieldKey: "a" },
        { source: "trigger", fieldKey: "b" },
      ],
      separator: " / ",
    };
    const out = renderNameParts(cfg, "Tpl", { ...emptyCtx, trigger: { a: "Foo", b: "Bar" } });
    expect(out).toBe("Foo / Bar");
  });
});

// ─── extractNamePartsRefs ───────────────────────────────────────

describe("extractNamePartsRefs", () => {
  // Catches: ref-extraction regressing for the publish-time validator. If
  // this returns [] when parts are present, no refs are checked and a
  // broken-ref template can publish.
  it("returns the parts list verbatim, in order", () => {
    const cfg: NameTemplateConfig = {
      prependTemplateName: true,
      parts: [
        { source: "trigger", fieldKey: "x" },
        { source: "stage", stageId: "s1", fieldKey: "y" },
        { source: "project", field: "name" },
      ],
    };
    const refs = extractNamePartsRefs(cfg);
    expect(refs).toHaveLength(3);
    expect(refs[0]).toEqual({ source: "trigger", fieldKey: "x" });
    expect(refs[1]).toEqual({ source: "stage", stageId: "s1", fieldKey: "y" });
    expect(refs[2]).toEqual({ source: "project", field: "name" });
  });

  // Catches: null/undefined config crashing the validator at publish.
  it("returns [] for null/undefined/empty config", () => {
    expect(extractNamePartsRefs(null)).toEqual([]);
    expect(extractNamePartsRefs(undefined)).toEqual([]);
    expect(extractNamePartsRefs({ prependTemplateName: false, parts: [] })).toEqual([]);
  });
});

// ─── evaluateRule (Forms v2 condition DSL) ──────────────────────

describe("evaluateRule", () => {
  // Catches: the `equals` operator regressing. Used everywhere — field
  // visibility, edge conditions, validation rules.
  it("equals operator: returns true for matching scalar values, false otherwise", () => {
    expect(evaluateRule({ conditions: [{ field: "x", operator: "equals", value: 5 }] }, { x: 5 })).toBe(true);
    expect(evaluateRule({ conditions: [{ field: "x", operator: "equals", value: 5 }] }, { x: 6 })).toBe(false);
  });

  // Catches: G4 silent-failure regression — `in` is the human-intuitive
  // alias for `is_in`. If the alias is dropped, edge conditions written
  // against intuition silently evaluate false and instances get stuck.
  // Both must be in KNOWN_OPERATORS and produce identical results.
  it("`in` is an alias for `is_in` (G4 fix), both eval identically and both are KNOWN_OPERATORS", () => {
    expect(KNOWN_OPERATORS.has("in")).toBe(true);
    expect(KNOWN_OPERATORS.has("is_in")).toBe(true);
    const baseValues = { dept: "engineering" };
    // The DSL types are exhaustive; cast at the boundary where we deliberately
    // cross-check the alias is wired identically.
    const inRule = { conditions: [{ field: "dept", operator: "in" as never, value: ["engineering", "design"] }] };
    const isInRule = { conditions: [{ field: "dept", operator: "is_in" as never, value: ["engineering", "design"] }] };
    expect(evaluateRule(inRule, baseValues)).toBe(true);
    expect(evaluateRule(isInRule, baseValues)).toBe(true);
    expect(evaluateRule(inRule, { dept: "marketing" })).toBe(false);
    expect(evaluateRule(isInRule, { dept: "marketing" })).toBe(false);
  });
});

// ─── evaluateEdgeCondition (DAG-aware operators) ────────────────

describe("evaluateEdgeCondition", () => {
  // Catches: the $node.<ref>.<key> cross-node reference resolver
  // regressing. Edges between non-adjacent stages depend on this so they
  // can gate on earlier-stage answers (e.g., "skip stage 4 if stage 3 said
  // promotion_required: false"). Without it, those edges silently never
  // fire and instances stall.
  it("$node.<ref>.<key> resolves to the named node's submission value", () => {
    const submissions = new Map<string, Record<string, unknown>>();
    submissions.set("stage_3", { promotion_required: true });
    const rule = {
      conditions: [{ field: "$node.stage_3.promotion_required", operator: "equals", value: true }],
    };
    expect(evaluateEdgeCondition(rule, /* current */ {}, submissions)).toBe(true);
    submissions.set("stage_3", { promotion_required: false });
    expect(evaluateEdgeCondition(rule, /* current */ {}, submissions)).toBe(false);
  });
});

// ─── resolveOwner (4 resolver kinds) — needs DB ─────────────────

describe("resolveOwner", () => {
  // The other tests in this file are pure JS, but resolveOwner queries
  // prisma.user / prisma.workspaceRole / prisma.workspaceRoleMember /
  // prisma.workspaceMember. Each test seeds the minimum it needs.
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    // resetDb (in setup.ts beforeEach) already truncated. Seed the floor.
    await prisma.user.create({
      data: { id: "owner-test-user", clerkId: "clerk_owner_test", email: "owner@test.local", updatedAt: new Date() },
    });
    const co = await prisma.company.create({
      data: { name: "Owner Test Co", slug: `owner-co-${Math.random().toString(36).slice(2, 10)}` },
    });
    await prisma.workspace.create({
      data: { id: "owner-test-ws", name: "Owner Test", slug: "owner-test", companyId: co.id, updatedAt: new Date() },
    });
    workspaceId = "owner-test-ws";
    userId = "owner-test-user";
  });

  // Catches: ownerResolver.type="user" path regression. Without this,
  // every direct user assignment on a node (e.g., "this stage is always
  // owned by Maria") fails resolution and the instance lands BLOCKED.
  it("type=user resolves to the named user when present, fails when missing", async () => {
    const node = { ref: "n", formId: "f", label: "n", ownerResolver: { type: "user", userId } } as unknown as FormProcessNodeDef;
    const ok = await resolveOwner(prisma, node, new Map(), workspaceId);
    expect(ok).toEqual({ resolved: true, userId, fallback: false });

    const missingNode = { ...node, ownerResolver: { type: "user", userId: "ghost-user" } } as unknown as FormProcessNodeDef;
    const fail = await resolveOwner(prisma, missingNode, new Map(), workspaceId);
    expect(fail.resolved).toBe(false);
    if (!fail.resolved) expect(fail.reason).toMatch(/ghost-user/);
  });

  // Catches: type=role resolver loses the role-member lookup, leaving
  // role-based assignment effectively dead. Most production templates
  // use role resolvers so this is the highest-traffic path.
  it("type=role resolves via WorkspaceRoleMember when role exists and has a member", async () => {
    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: "activity_owner", capabilities: {}, updatedAt: new Date() },
    });
    await prisma.workspaceRoleMember.create({ data: { workspaceId, roleId: role.id, userId } });
    const node = {
      ref: "n", formId: "f", label: "n",
      ownerResolver: { type: "role", roleKey: "activity_owner" },
    } as unknown as FormProcessNodeDef;
    const result = await resolveOwner(prisma, node, new Map(), workspaceId);
    expect(result).toEqual({ resolved: true, userId, fallback: false });
  });

  // Catches: type=field resolver losing the cross-node lookup. Used when
  // a stage assigns its owner from an earlier-stage submission's user-picker
  // field. Without it, those nodes never get an assignee.
  it("type=field resolves the user id from a named node's submission value", async () => {
    const submissions = new Map<string, Record<string, unknown>>();
    submissions.set("stage_1", { selected_owner: userId });
    const node = {
      ref: "n", formId: "f", label: "n",
      ownerResolver: { type: "field", nodeRef: "stage_1", fieldKey: "selected_owner" },
    } as unknown as FormProcessNodeDef;
    const result = await resolveOwner(prisma, node, submissions, workspaceId);
    expect(result).toEqual({ resolved: true, userId, fallback: false });
  });

  // Catches: the responsibleUserId fallback path regressing. Critical for
  // the "role exists but is unstaffed" failure mode — without fallback, the
  // instance blocks; with it, the template creator gets the work and can
  // reassign. This is the safety net the SLA worker depends on for the
  // escalate_responsible action to land somewhere.
  it("type=role with empty role membership falls back to responsibleUserId (fallback flag set)", async () => {
    await prisma.workspaceRole.create({
      data: { workspaceId, name: "vacant_role", capabilities: {}, updatedAt: new Date() },
    });
    // No member added — role is intentionally empty.
    const node = {
      ref: "n", formId: "f", label: "n",
      ownerResolver: { type: "role", roleKey: "vacant_role" },
    } as unknown as FormProcessNodeDef;
    const result = await resolveOwner(prisma, node, new Map(), workspaceId, userId);
    expect(result.resolved).toBe(true);
    if (result.resolved) {
      expect(result.userId).toBe(userId);
      expect(result.fallback).toBe(true);
      if (result.fallback) expect(result.roleKey).toBe("vacant_role");
    }
  });

  // Catches: type=submitter resolver dropping the nodeSubmitters lookup.
  // Used when the next stage's owner is naturally whoever filled out the
  // prior stage — no explicit user-picker field needed on the form.
  it("type=submitter resolves to the submitter id from nodeSubmitters when present", async () => {
    const submitters = new Map<string, string>();
    submitters.set("stage_1", userId);
    const node = {
      ref: "n", formId: "f", label: "n",
      ownerResolver: { type: "submitter", nodeRef: "stage_1" },
    } as unknown as FormProcessNodeDef;
    const result = await resolveOwner(prisma, node, new Map(), workspaceId, undefined, submitters);
    expect(result).toEqual({ resolved: true, userId, fallback: false });
  });

  // Catches: regression where a missing nodeSubmitters entry silently
  // resolves to an empty string or the wrong user. The contract is to fail
  // resolution loudly so the instance lands BLOCKED_UNRESOLVED_OWNER with a
  // diagnostic — not to assign someone arbitrary.
  it("type=submitter with no submission yet returns resolved:false with a clear reason", async () => {
    const node = {
      ref: "n", formId: "f", label: "n",
      ownerResolver: { type: "submitter", nodeRef: "stage_1" },
    } as unknown as FormProcessNodeDef;
    const result = await resolveOwner(prisma, node, new Map(), workspaceId, undefined, new Map());
    expect(result.resolved).toBe(false);
    if (!result.resolved) expect(result.reason).toMatch(/stage_1/);
  });
});
