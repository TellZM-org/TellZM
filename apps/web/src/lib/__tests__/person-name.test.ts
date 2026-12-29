import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { personName } from "../person-name";

it("takes the name, then the address where it is sent, then the list of people", () => {
  expect(personName({ id: "a", name: "Ada", email: "ada@example.test" })).toBe("Ada");
  expect(personName({ id: "a", name: null, email: "ada@example.test" })).toBe("ada@example.test");
  expect(personName({ id: "a", name: null }, { a: "ada@example.test" })).toBe("ada@example.test");
  // Without "View Members" the address is empty.
  expect(personName({ id: "a", name: null, email: "" })).toBe("Somebody");
  expect(personName(null)).toBe("Somebody");
});

it("no screen puts an address in the place of a name by itself", () => {
  const root = path.resolve(__dirname, "../../..");
  const found = ["app", "src"].flatMap((top) =>
    readdirSync(path.join(root, top), { recursive: true, encoding: "utf8" })
      .filter((name) => /\.tsx?$/.test(name) && !/__tests__|cloud|admin|person-name\.ts/.test(name))
      .flatMap((name) => readFileSync(path.join(root, top, name), "utf8").split("\n").filter((line) => /\.name (\?\?|\|\|) [\w.?]*\.email\b/.test(line)).map((line) => `${name}: ${line.trim()}`)),
  );
  expect(found, "use personName: an address is not sent with a thing any more").toEqual([]);
});
