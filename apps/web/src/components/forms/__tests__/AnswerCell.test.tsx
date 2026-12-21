import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { answerText } from "@axon/shared-types";
import { AnswerCell } from "../AnswerCell";

afterEach(cleanup);

const file = (fileName: string, storageUrl: string) => ({ fileId: fileName, fileName, storageUrl });

it("every file of an answer is a link with its name", () => {
  render(<AnswerCell answer={[file("plan.pdf", "https://files.example/1"), file("photo.png", "https://files.example/2")]} />);
  expect(screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["plan.pdf", "https://files.example/1"],
    ["photo.png", "https://files.example/2"],
  ]);
});

it("an address a stranger made up is never a link", () => {
  render(<AnswerCell answer={[file("plan.pdf", "javascript:alert(1)"), file("page", "data:text/html,<script>1</script>")]} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText("plan.pdf")).toBeInTheDocument();
});

it.each([
  [["A", "B"], "A, B"],
  [true, "Yes"],
  [0, "0"],
  [null, ""],
  [[file("plan.pdf", "x")], "plan.pdf"],
  [[{ item: "Pen", count: 2 }, { item: "Ink", count: 1 }], "item: Pen, count: 2; item: Ink, count: 1"],
])("%j as text", (answer, text) => {
  expect(answerText(answer)).toBe(text);
});
