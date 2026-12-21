import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FormFieldDef } from "@axon/shared-types";
import { AnswerCell } from "../AnswerCell";

afterEach(cleanup);

describe("AnswerCell table group labels", () => {
  it("shows column names instead of internal sub keys", () => {
    const field: FormFieldDef = {
      key: "rows",
      type: "table_group",
      label: "Guests",
      required: false,
      tableGroupConfig: {
        minRows: 1,
        maxRows: 10,
        defaultRows: 1,
        reorderable: false,
        allowAddRemove: true,
        subFields: [
          { key: "guest_name", type: "text", label: "Name", required: false },
          { key: "seat", type: "text", label: "Seat", required: false },
        ],
      },
    };
    const answer = [{ guest_name: "Anna", seat: "A1" }];
    render(<AnswerCell answer={answer} field={field} />);
    expect(screen.getByText(/Name: Anna/)).toBeTruthy();
    expect(screen.queryByText(/sub_/)).toBeNull();
  });
});