import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { WidgetRenderer } from "../WidgetRenderer";

describe("WidgetRenderer unsaved widgets", () => {
  it("prompts to save the report instead of showing load failure", () => {
    render(
      <WidgetRenderer
        widgetId="widget_123"
        widgetType="NUMBER_TILE"
        title="Number"
        isConfigured
        dataResult={undefined}
        isLoading={false}
        onConfigure={() => {}}
      />,
    );
    expect(screen.getByText(/Save the report to see its data/i)).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load data/i)).not.toBeInTheDocument();
  });
});