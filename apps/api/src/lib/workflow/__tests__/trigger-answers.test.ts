import { describe, expect, it } from "vitest";
import { startDateFromTrigger, titleFromTrigger } from "../trigger-answers.js";

const submitted = (values: Record<string, unknown>) => ({ ...values, formId: "form-1", formName: "Brief", values });

describe("what a wire takes from its event", () => {
  it("without settings takes the first text and the first date a person gave", () => {
    const payload = submitted({ start_date: "2027-08-20", amount: 3, empty: " ", promotion_name: "Back to school" });
    expect(titleFromTrigger(payload, {})).toBe("Back to school");
    expect(startDateFromTrigger(payload, {})).toBe("2027-08-20");
  });

  it("never takes an id of another kind of event for a name", () => {
    expect(titleFromTrigger({ instanceId: "cm123", templateId: "cm456" }, {})).toBeNull();
  });

  it("ignores a named field that holds no date", () => {
    expect(startDateFromTrigger(submitted({ when: "soon" }), { date_field: "when" })).toBeNull();
  });
});
