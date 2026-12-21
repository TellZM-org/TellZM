// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Input } from "../Input";

describe("Input accessibility", () => {
  it("ties the label to the field and announces an error", () => {
    render(<Input label="E-mail address" error="Required" />);
    const field = screen.getByLabelText("E-mail address");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAttribute("aria-describedby");
    expect(screen.getByRole("alert")).toHaveTextContent("Required");
  });
});
