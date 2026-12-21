import { describe, expect, it } from "vitest";
import { TellzmOAuth2Api } from "../../credentials/TellzmOAuth2Api.credentials.js";
import { CLOUD_ENDPOINTS, endpointsFor, requestUrl } from "../../nodes/Tellzm/helpers/tellzmUrls.js";

const credential = new TellzmOAuth2Api();

/** What n8n does with `={{ ... }}`: evaluate it with the credential's own values. */
function evaluate(expression: string, values: Record<string, string>): string {
  const code = /^=\{\{(.*)\}\}$/s.exec(expression)![1]!;
  return new Function("$self", "$credentials", `return (${code})`)(values, values) as string;
}
const hidden = (name: string) => String(credential.properties.find((p) => p.name === name)!.default);

function endpointsInN8n(values: Record<string, string>) {
  return {
    authUrl: evaluate(hidden("authUrl"), values),
    accessTokenUrl: evaluate(hidden("accessTokenUrl"), values),
    resource: new URLSearchParams(evaluate(hidden("authQueryParameters"), values)).get("resource"),
    apiBase: evaluate(credential.test.request.baseURL!, values),
  };
}

const SELF_HOSTED = {
  authUrl: "https://tellzm.example.com/oauth/authorize",
  accessTokenUrl: "https://tellzm.example.com/api/oauth/token",
  resource: "https://tellzm.example.com/mcp",
  apiBase: "https://tellzm.example.com/api",
};

describe("the addresses of one TellZM", () => {
  it("the cloud's addresses are the ones that are in use", () => {
    expect(CLOUD_ENDPOINTS).toEqual({
      authUrl: "https://tellzm.com/oauth/authorize",
      accessTokenUrl: "https://api.tellzm.com/oauth/token",
      resource: "https://mcp.tellzm.com/",
      apiBase: "https://api.tellzm.com",
    });
  });

  it.each([
    ["a credential saved before the field existed", {}, CLOUD_ENDPOINTS],
    ["an empty field", { tellzmAddress: " " }, CLOUD_ENDPOINTS],
    ["the cloud", { tellzmAddress: "https://tellzm.com" }, CLOUD_ENDPOINTS],
    ["the cloud with a slash", { tellzmAddress: "https://tellzm.com/" }, CLOUD_ENDPOINTS],
    ["a self-hosted TellZM", { tellzmAddress: "https://tellzm.example.com" }, SELF_HOSTED],
    ["a self-hosted TellZM with a slash", { tellzmAddress: " https://tellzm.example.com/ " }, SELF_HOSTED],
  ])("%s: our code and n8n's hidden fields agree", (_label, values: Record<string, string>, expected) => {
    expect(endpointsFor(values["tellzmAddress"])).toEqual(expected);
    expect(endpointsInN8n(values)).toEqual(expected);
  });

  it.each(["tellzm.example.com", "ftp://tellzm.example.com", "https://tellzm.example.com/app", "https://a:b@tellzm.example.com"])(
    "refuses %s",
    (address) => expect(() => endpointsFor(address)).toThrow(/address/),
  );

  it("takes http only where nobody on the internet is in between", () => {
    for (const host of ["localhost:8080", "web", "tellzm.local", "10.0.0.5", "172.20.0.3", "192.168.1.4:3000", "127.0.0.1", "[::1]"]) {
      expect(endpointsFor(`http://${host}`).apiBase).toBe(`http://${host}/api`);
    }
    for (const host of ["tellzm.example.com", "172.32.0.1", "8.8.8.8", "10.0.0.5.evil.example", "[2001:db8::1]"]) {
      expect(() => endpointsFor(`http://${host}`), host).toThrow(/https/);
    }
  });
});

describe("the address of one request", () => {
  const own = { tellzmAddress: "https://tellzm.example.com" };

  it("stays on the TellZM of the credential", () => {
    expect(requestUrl({}, "/tasks?limit=5")).toBe("https://api.tellzm.com/tasks?limit=5");
    expect(requestUrl(own, "tasks")).toBe("https://tellzm.example.com/api/tasks");
    expect(requestUrl(own, "https://tellzm.example.com/api/tasks")).toBe("https://tellzm.example.com/api/tasks");
  });

  it.each(["https://evil.example/tasks", "https://tellzm.example.com.evil.example/", "http://tellzm.example.com/api/tasks"])(
    "never sends the sign-in to %s",
    (path) => expect(() => requestUrl(own, path)).toThrow(),
  );

  it("TELLZM_API_BASE wins over the credential", () => {
    expect(requestUrl(own, "/tasks", "http://localhost:4000/")).toBe("http://localhost:4000/tasks");
    expect(requestUrl(own, "/tasks", "")).toBe("https://tellzm.example.com/api/tasks");
  });
});
