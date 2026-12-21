import { describe, expect, it } from "vitest";
import type { EditionPorts } from "../ports.js";
import { getPort, resetEditionForTests, setEditionPorts } from "../registry.js";

describe("edition registry", () => {
  it("returns community ports by default", () => {
    resetEditionForTests();
    expect(getPort("companies").companyLimit()).toBe(1);
  });

  it("throws when two modules fill the same port", () => {
    resetEditionForTests();
    const stubAuth = getPort("auth");
    setEditionPorts({ auth: stubAuth }, "ee");
    expect(() => setEditionPorts({ auth: stubAuth }, "cloud")).toThrow(
      /filled by both "ee" and "cloud"/,
    );
    resetEditionForTests();
  });

  it("reads ports at call time after replacement", () => {
    resetEditionForTests();
    const replacement: EditionPorts["companies"] = {
      companyLimit: () => null,
      createsCompanyForNewUser: () => true,
    };
    setEditionPorts({ companies: replacement }, "cloud");
    expect(getPort("companies").companyLimit()).toBe(null);
    resetEditionForTests();
  });
});
