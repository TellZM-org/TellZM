import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  IntegrationAdapter,
  ExternalRecord,
  FetchConfig,
  Credentials,
  NormalizedEvent,
} from "../base/adapter.js";
import { registerAdapter } from "../base/adapter.js";

type GitHubConfig = FetchConfig & {
  owner?: string;
  repo?: string;
  state?: string;
  labels?: string;
  perPage?: number;
};

type GitHubIssue = {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  user: { login: string; id: number } | null;
  assignee: { login: string; id: number } | null;
  labels: Array<{ name: string; color: string }>;
  milestone: { title: string; number: number } | null;
};

const GITHUB_API_BASE = "https://api.github.com";

const githubAdapter: IntegrationAdapter = {
  provider: "GITHUB",

  getAuthUrl(callbackUrl: string): string | null {
    const clientId = process.env["GITHUB_CLIENT_ID"];
    if (!clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      scope: "repo",
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  },

  async fetchRecords(
    config: FetchConfig,
    credentials: Credentials,
  ): Promise<ExternalRecord[]> {
    const ghConfig = config as GitHubConfig;
    const owner = ghConfig.owner;
    const repo = ghConfig.repo;

    if (!owner || !repo) {
      throw new Error("GitHub adapter requires owner and repo in config");
    }

    const token = credentials["accessToken"] as string | undefined;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "Axon-Integration/1.0",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const perPage = ghConfig.perPage ?? 100;
    const state = ghConfig.state ?? "open";
    const allRecords: ExternalRecord[] = [];
    let page = 1;
    const maxPages = 10;

    while (page <= maxPages) {
      const params = new URLSearchParams({
        state,
        per_page: String(perPage),
        page: String(page),
      });
      if (ghConfig.labels) {
        params.set("labels", ghConfig.labels);
      }

      const url = `${GITHUB_API_BASE}/repos/${owner}/${repo}/issues?${params.toString()}`;
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) {
        throw new Error(
          `GitHub API request failed: ${response.status} ${response.statusText}`,
        );
      }

      const issues = (await response.json()) as GitHubIssue[];

      if (issues.length === 0) break;

      for (const issue of issues) {
        // Skip pull requests (they come through /issues too)
        if ("pull_request" in (issue as Record<string, unknown>)) continue;

        allRecords.push({
          id: String(issue.number),
          entity: "github.issue",
          fields: {
            title: issue.title,
            description: issue.body,
            status: issue.state === "closed" ? "done" : "todo",
            externalUrl: issue.html_url,
            author: issue.user?.login ?? null,
            assignee: issue.assignee?.login ?? null,
            labels: issue.labels.map((l) => l.name),
            milestone: issue.milestone?.title ?? null,
            createdAt: issue.created_at,
            updatedAt: issue.updated_at,
            issueNumber: issue.number,
          },
          rawPayload: issue,
        });
      }

      if (issues.length < perPage) break;
      page++;
    }

    return allRecords;
  },

  async pushRecord(
    record: Record<string, unknown>,
    config: Record<string, unknown>,
    credentials: Credentials,
  ): Promise<ExternalRecord> {
    const owner = config["owner"] as string | undefined;
    const repo = config["repo"] as string | undefined;
    if (!owner || !repo) {
      throw new Error("GitHub adapter requires owner and repo in config");
    }

    const token = credentials["accessToken"] as string | undefined;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
      "User-Agent": "Axon-Integration/1.0",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    const body = {
      title: record["title"] ?? "Untitled",
      body: record["description"] ?? "",
      labels: record["labels"] ?? [],
    };

    const url = `${GITHUB_API_BASE}/repos/${owner}/${repo}/issues`;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      throw new Error(
        `GitHub issue creation failed: ${response.status} ${response.statusText}`,
      );
    }

    const issue = (await response.json()) as GitHubIssue;

    return {
      id: String(issue.number),
      entity: "github.issue",
      fields: {
        title: issue.title,
        description: issue.body,
        status: issue.state === "closed" ? "done" : "todo",
        externalUrl: issue.html_url,
        issueNumber: issue.number,
      },
      rawPayload: issue,
    };
  },

  verifyWebhookSignature(
    payload: Buffer,
    signature: string,
    secret: string,
  ): boolean {
    const expected = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;

    if (signature.length !== expected.length) return false;

    try {
      return timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(expected),
      );
    } catch {
      return false;
    }
  },

  parseWebhookEvent(payload: unknown): NormalizedEvent {
    if (typeof payload !== "object" || payload === null) return null;
    const obj = payload as Record<string, unknown>;
    const action = obj["action"] as string | undefined;
    const issue = obj["issue"] as Record<string, unknown> | undefined;

    if (!issue) return null;

    return {
      type: `github.issue.${action ?? "unknown"}`,
      externalId: String(issue["number"] ?? ""),
      fields: {
        title: issue["title"],
        description: issue["body"],
        state: issue["state"],
        html_url: issue["html_url"],
      },
    };
  },
};

registerAdapter(githubAdapter);

export { githubAdapter };
