import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { networkFailure } from "../network-failure.js";
import { safeRequest } from "../safe-fetch.js";

/** A port nobody listens on. */
async function closedPort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

const failure = (url: string) => fetch(url).then(() => null, networkFailure);

it("says why fetch failed, without the address", async () => {
  expect(await failure(`http://127.0.0.1:${await closedPort()}/`)).toBe("The server refused the connection");
  expect(await failure("http://no-such-host.invalid/")).toMatch(/^(No server with this name was found|The name of the server could not be looked up)$/);
});

it("the guarded sender says the same", async () => {
  const result = await safeRequest(`http://127.0.0.1:${await closedPort()}/`, {
    method: "GET", maxBytes: 100, isAllowedAddress: () => true,
  });
  expect(result).toMatchObject({ ok: false, reason: "NETWORK", message: "The server refused the connection" });
});

it("leaves every other error to its own words", () => {
  expect(networkFailure(new Error("GitHub API error: 401"))).toBeNull();
});
