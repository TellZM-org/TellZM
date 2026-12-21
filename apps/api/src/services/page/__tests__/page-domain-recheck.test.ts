/**
 * Spec 078 T247 — recheckVerifiedDomains re-checks every verified domain with
 * the real TXT lookup and reports the failing ones, changing nothing.
 *
 * No database: the store is a mocked Prisma surface (findMany only) and the
 * DNS resolver is a mocked TxtResolver.
 */
import { describe, it, expect, vi } from "vitest";
import {
  recheckVerifiedDomains,
  txtRecordHasToken,
  type TxtResolver,
  type VerifiedDomainRow,
} from "../page-domain.service.js";

const ROWS: VerifiedDomainRow[] = [
  { id: "d1", workspaceId: "w1", domain: "ok.example.com", verificationToken: "axon-verify-aaa" },
  { id: "d2", workspaceId: "w1", domain: "gone.example.com", verificationToken: "axon-verify-bbb" },
  { id: "d3", workspaceId: "w2", domain: "broken.example.net", verificationToken: "axon-verify-ccc" },
];

/** A store that answers findMany with the given rows, and nothing else. */
function mockStore(rows: VerifiedDomainRow[]) {
  const findMany = vi.fn(async () => rows);
  return { store: { publicDomain: { findMany } }, findMany };
}

/** A resolver that answers from a table; a domain missing from it fails the lookup. */
function resolverFor(answers: Record<string, string[][]>): TxtResolver {
  return {
    resolveTxt: async (domain) => {
      const answer = answers[domain];
      if (answer === undefined) throw new Error(`ENOTFOUND ${domain}`);
      return answer;
    },
  };
}

describe("recheckVerifiedDomains (T247)", () => {
  it("lists only the domains whose TXT record no longer carries the token", async () => {
    const { store } = mockStore(ROWS);
    const resolver = resolverFor({
      "ok.example.com": [["axon-verify-aaa"]],
      "gone.example.com": [["v=spf1 -all"]],
      // broken.example.net is absent: the lookup throws.
    });

    const report = await recheckVerifiedDomains(store, resolver);

    expect(report.checked).toBe(3);
    expect(report.failing.map((row) => row.id)).toEqual(["d2", "d3"]);
  });

  it("reports nothing as failing when every verified domain still carries its token", async () => {
    const { store } = mockStore(ROWS);
    const resolver = resolverFor({
      "ok.example.com": [["axon-verify-aaa"]],
      "gone.example.com": [["axon-verify-bbb"]],
      "broken.example.net": [["noise"], ["axon-verify-ccc"]],
    });

    const report = await recheckVerifiedDomains(store, resolver);

    expect(report).toEqual({ checked: 3, failing: [] });
  });

  it("checks nothing and looks up nothing when no domain is verified", async () => {
    const { store, findMany } = mockStore([]);
    const resolveTxt = vi.fn(async () => [["axon-verify-aaa"]]);

    const report = await recheckVerifiedDomains(store, { resolveTxt });

    expect(findMany).toHaveBeenCalledWith({ where: { verified: true } });
    expect(resolveTxt).not.toHaveBeenCalled();
    expect(report).toEqual({ checked: 0, failing: [] });
  });

  it("counts a lookup that hangs as failing, and cancels the resolver", async () => {
    const { store } = mockStore(ROWS.slice(0, 1));
    const cancel = vi.fn();
    const hanging: TxtResolver = {
      resolveTxt: () => new Promise<string[][]>(() => {}),
      cancel,
    };

    const report = await recheckVerifiedDomains(store, hanging, { timeoutMs: 10 });

    expect(report.failing.map((row) => row.id)).toEqual(["d1"]);
    expect(cancel).toHaveBeenCalled();
  });

  it("changes nothing: the store exposes findMany and nothing that writes", async () => {
    const { store, findMany } = mockStore(ROWS);

    await recheckVerifiedDomains(store, resolverFor({}));

    expect(Object.keys(store.publicDomain)).toEqual(["findMany"]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({ where: { verified: true } });
  });
});

describe("txtRecordHasToken (the one lookup shared with verifyDomain)", () => {
  it("joins the chunks of one TXT value before comparing", async () => {
    const ok = await txtRecordHasToken(
      "split.example.com",
      "axon-verify-0123456789abcdef",
      resolverFor({ "split.example.com": [["axon-verify-0123", "456789abcdef"]] }),
    );
    expect(ok).toBe(true);
  });

  it("answers false, never a throw, when the resolver fails", async () => {
    const ok = await txtRecordHasToken("down.example.com", "axon-verify-aaa", resolverFor({}));
    expect(ok).toBe(false);
  });
});
