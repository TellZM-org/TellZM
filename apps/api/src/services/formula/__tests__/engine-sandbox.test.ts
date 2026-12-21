import { describe, expect, it } from "vitest";
import { renderInSandbox, FORMULA_ENGINE_CONFIG } from "../formula-engine.service.js";

const DELIVERY_NOTE_TEMPLATE = `{%- if order.store == 'sa_en' -%}
{%- if order.delivery_type == 'HOME' -%}
Delivery will start on {{ order.shipping_date }} from 8:00 AM.
{%- elif order.delivery_type == 'PICKUP' -%}
Please collect your order on {{ order.shipping_date }} from 10:00 AM.
{%- else -%}
Delivery note for {{ order.delivery_type }} on {{ order.shipping_date }}.
{%- endif -%}
{%- elif order.store == 'sa_ar' -%}
{%- if order.delivery_type == 'HOME' -%}
سيتبدأ التوصيل في {{ order.shipping_date }} من 8:00 صباحاً.
{%- else -%}
ملاحظة التوصيل: {{ order.delivery_type }} في {{ order.shipping_date }}.
{%- endif -%}
{%- else -%}
Unknown store.
{%- endif -%}`;

describe("formula engine sandbox (SC-002)", () => {
  it("renders the delivery-note template for English home delivery", async () => {
    const result = await renderInSandbox(DELIVERY_NOTE_TEMPLATE, {
      order: {
        shipping_date: "Friday 19th of September, 2025",
        delivery_type: "HOME",
        store: "sa_en",
      },
    });

    expect(result).toEqual({
      ok: true,
      output: "Delivery will start on Friday 19th of September, 2025 from 8:00 AM.",
    });
  });

  it("renders the delivery-note template for Arabic home delivery", async () => {
    const result = await renderInSandbox(DELIVERY_NOTE_TEMPLATE, {
      order: {
        shipping_date: "الجمعة 19 سبتمبر 2025",
        delivery_type: "HOME",
        store: "sa_ar",
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toBe("سيتبدأ التوصيل في الجمعة 19 سبتمبر 2025 من 8:00 صباحاً.");
    }
  });

  it("blocks template access to require/fs/process/global", async () => {
    const cases = [
      "{{ require('fs').readFileSync('/etc/passwd') }}",
      "{{ process.env.SECRET }}",
      "{{ global.process.mainModule.require('child_process') }}",
      "{% set x = require('fs') %}{{ x }}",
    ];

    for (const template of cases) {
      const result = await renderInSandbox(template, {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(["SANDBOX_BLOCKED", "RUNTIME_ERROR", "TEMPLATE_ERROR"]).toContain(result.code);
      }
    }
  });

  it("contains prototype pollution via variable values", async () => {
    const pollutedKey = "__proto__";
    const result = await renderInSandbox("{{ greeting }}", {
      [pollutedKey]: { polluted: true },
      greeting: "hello",
    });

    expect(result.ok).toBe(true);
    expect((Object.prototype as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("does not execute template syntax passed as a variable value", async () => {
    const result = await renderInSandbox("Value: {{ userInput }}", {
      userInput: "{{ 7*7 }}",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toBe("Value: {{ 7*7 }}");
      expect(result.output).not.toContain("49");
    }
  });

  it("returns LIMIT_EXCEEDED for an infinite loop", async () => {
    const result = await renderInSandbox(
      "{% for i in range(5000) %}{% for j in range(5000) %}x{% endfor %}{% endfor %}",
      {},
      { hardTimeoutMs: 300 },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("LIMIT_EXCEEDED");
    }
  }, 10_000);

  it("returns LIMIT_EXCEEDED for huge output", async () => {
    const result = await renderInSandbox(
      "{% for i in range(5000) %}{{ 'x' * 200 }}{% endfor %}",
      {},
      { outputBytes: 4096 },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("LIMIT_EXCEEDED");
    }
  });

  it("returns LIMIT_EXCEEDED for oversized input before dispatch", async () => {
    const huge = "x".repeat(FORMULA_ENGINE_CONFIG.inputBytes + 1024);
    const result = await renderInSandbox("{{ payload }}", { payload: huge }, {
      inputBytes: 1024,
    });

    expect(result).toEqual({
      ok: false,
      code: "LIMIT_EXCEEDED",
      message: "Template and variables exceed the input size limit",
    });
  });

  it("returns LIMIT_EXCEEDED or RUNTIME_ERROR for deep recursion", async () => {
    const result = await renderInSandbox(
      `{% macro recurse(n) -%}
{%- if n > 0 -%}{{ recurse(n - 1) }}{%- endif -%}
{%- endmacro -%}
{{ recurse(200000) }}`,
      {},
      { hardTimeoutMs: 800 },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(["LIMIT_EXCEEDED", "RUNTIME_ERROR", "TEMPLATE_ERROR"]).toContain(result.code);
    }
  }, 10_000);

  it("leaves the process healthy after adversarial renders", async () => {
    await renderInSandbox("{{ process.mainModule }}", {});
    await renderInSandbox("{% for i in range(1000000000) %}z{% endfor %}", {}, {
      hardTimeoutMs: 200,
    });

    const healthy = await renderInSandbox("OK: {{ value }}", { value: "yes" });
    expect(healthy).toEqual({ ok: true, output: "OK: yes" });
  }, 15_000);
});
