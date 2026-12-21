/** A custom URL field offers its open-link button only for a safe address. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import FieldValueEditor from "../FieldValueEditor";

afterEach(cleanup);

const field = { id: "cf1", name: "Site", type: "URL", config: null };

describe("FieldValueEditor url", () => {
  it("links a safe address", () => {
    const { container } = render(<FieldValueEditor field={field} value="https://example.com/a" onChange={() => {}} />);
    expect(container.querySelector('a[href="https://example.com/a"]')).not.toBeNull();
  });

  it("offers no link for any other address", () => {
    const { container } = render(<FieldValueEditor field={field} value="javascript:alert(1)" onChange={() => {}} />);
    expect(container.querySelector("a")).toBeNull();
  });
});
