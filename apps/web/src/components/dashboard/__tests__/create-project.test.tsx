// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EmptyProjectState } from "../EmptyProjectState";
import { QuickActions } from "../QuickActions";

afterEach(cleanup);

it.each([true, false])("a new project is offered only to those who may create one (%s)", (may) => {
  render(
    <>
      <QuickActions onNewTask={() => {}} onNewProject={() => {}} showNewProject={may} />
      <EmptyProjectState onCreateProject={() => {}} showCreate={may} />
    </>,
  );
  expect(screen.getByRole("button", { name: "New Task" })).toBeInTheDocument();
  expect(screen.queryAllByRole("button", { name: /(New|Create) Project/ })).toHaveLength(may ? 2 : 0);
});
