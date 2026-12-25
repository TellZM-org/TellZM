/**
 * MCP tools for Teams (feature 019).
 *
 * Read scope (`teams.read`): list / get teams + members.
 * Write scope (`teams.write`): create / update / delete teams, add /
 * remove team members.
 *
 * The underlying service does its own membership / role checks; MCP
 * scope is the outer gate.
 */
import * as teamService from "../../team.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type {
  AddTeamMemberInput,
  CreateTeamInput,
  TeamMemberRole,
  UpdateTeamInput,
} from "@axon/shared-types";
import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";
import { answerOrOverview, CONFIRM_ACCESS_LOSS, confirmationArg } from "./access-loss.js";
import { assertTeamInWorkspace } from "./tenancy.js";

export function getTeamsTools(): ToolDefinition[] {
  return [
    {
      name: "list_teams",
      description: "List teams in the connected workspace.",
      requiredScope: "teams.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const result = await teamService.listTeams(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
        );
        if (isServiceError(result)) throw new Error(result.message);
        return { teams: result.data, total: (result.data as unknown[]).length };
      },
    },

    {
      name: "get_team",
      description: "Fetch a team's details (name, lead, members, role).",
      requiredScope: "teams.read",
      inputSchema: {
        type: "object",
        properties: { teamId: { type: "string" } },
        required: ["teamId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const teamId = stringArg(args, "teamId");
        if (!teamId) throw new Error("teamId is required");
        // Tenancy: the service answers a foreign id differently from a missing
        // one (membership FORBIDDEN vs NOT_FOUND) — scope the lookup first so
        // both answer the same "Team not found".
        await assertTeamInWorkspace(ctx, teamId);
        const result = await teamService.getTeam(ctx.prisma, teamId, ctx.connection.userId);
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "create_team",
      description: "Create a new team in the connected workspace.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "1–100 chars" },
          description: { type: ["string", "null"] },
          color: { type: ["string", "null"], description: "Hex color or theme name" },
          leadId: { type: ["string", "null"], description: "User id of the team lead" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const desc = stringArg(args, "description");
        const color = stringArg(args, "color");
        const leadId = stringArg(args, "leadId");
        const input: CreateTeamInput = {
          name: String(args["name"]),
          ...(desc !== undefined ? { description: desc } : {}),
          ...(color !== undefined ? { color } : {}),
          ...(leadId !== undefined ? { leadId } : {}),
        };
        const result = await teamService.createTeam(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          input,
        );
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "update_team",
      description: "Patch a team's metadata.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          teamId: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          color: { type: ["string", "null"] },
          leadId: { type: ["string", "null"] },
        },
        required: ["teamId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const teamId = stringArg(args, "teamId");
        if (!teamId) throw new Error("teamId is required");
        await assertTeamInWorkspace(ctx, teamId);
        const patch: UpdateTeamInput = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if ("description" in args) patch.description = (args["description"] as string | null);
        if ("color" in args) patch.color = (args["color"] as string | null);
        if ("leadId" in args) patch.leadId = (args["leadId"] as string | null);
        const result = await teamService.updateTeam(ctx.prisma, teamId, ctx.connection.userId, patch);
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_team",
      description: "Delete a team. Removes all team memberships in the same call. Asks for a confirmation first when projects would close to somebody.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: { teamId: { type: "string" }, confirm_access_loss: CONFIRM_ACCESS_LOSS },
        required: ["teamId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const teamId = stringArg(args, "teamId");
        if (!teamId) throw new Error("teamId is required");
        await assertTeamInWorkspace(ctx, teamId);
        return answerOrOverview(await teamService.deleteTeam(ctx.prisma, teamId, ctx.connection.userId, confirmationArg(args)));
      },
    },

    {
      name: "add_team_member",
      description: "Add a workspace user to a team. role ∈ LEAD | MEMBER (default MEMBER).",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          teamId: { type: "string" },
          userId: { type: "string" },
          role: { type: "string", enum: ["LEAD", "MEMBER"] },
        },
        required: ["teamId", "userId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const teamId = stringArg(args, "teamId");
        const memberUserId = stringArg(args, "userId");
        if (!teamId || !memberUserId) throw new Error("teamId and userId are required");
        await assertTeamInWorkspace(ctx, teamId);
        const input: AddTeamMemberInput = {
          userId: memberUserId,
          role: ((stringArg(args, "role") as TeamMemberRole | undefined) ?? "MEMBER") as TeamMemberRole,
        };
        const result = await teamService.addMember(ctx.prisma, teamId, ctx.connection.userId, input);
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "remove_team_member",
      description: "Remove a user from a team. Asks for a confirmation first when projects would close to somebody.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          teamId: { type: "string" },
          userId: { type: "string" },
          confirm_access_loss: CONFIRM_ACCESS_LOSS,
        },
        required: ["teamId", "userId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const teamId = stringArg(args, "teamId");
        const memberUserId = stringArg(args, "userId");
        if (!teamId || !memberUserId) throw new Error("teamId and userId are required");
        await assertTeamInWorkspace(ctx, teamId);
        return answerOrOverview(
          await teamService.removeMember(ctx.prisma, teamId, ctx.connection.userId, memberUserId, confirmationArg(args)),
        );
      },
    },
  ];
}
