import type { EntitlementsPort } from "./ports.js";
import { getPort } from "./registry.js";

export type {
  AssertOptions,
  AssertScope,
  BillingCapability,
  BillingDb,
  BillingResource,
  CompanyCapabilities,
  CompanyUsage,
  EffectivePlanResult,
  EffectivePlanScope,
  EnforcementMode,
  EntitlementsResult,
  McpPlanLimits,
  RecordBillingAuditInput,
  RunPauseDecision,
  SeatChargeConfirmationDetails,
  SeatCounts,
  SeatPreviewInput,
} from "./ports.js";

/** Looked up at each call: the edition is chosen after this module is imported. */
function fromPort<K extends keyof EntitlementsPort>(name: K) {
  return (...args: Parameters<EntitlementsPort[K]>): ReturnType<EntitlementsPort[K]> => {
    const call = getPort("entitlements")[name] as (
      ...a: Parameters<EntitlementsPort[K]>
    ) => ReturnType<EntitlementsPort[K]>;
    return call(...args);
  };
}

export const enforcementMode = fromPort("enforcementMode");
export const getEntitlements = fromPort("getEntitlements");
export const getMcpLimits = fromPort("getMcpLimits");
export const getEffectivePlan = fromPort("getEffectivePlan");
export const getCompanyWorkspaceIds = fromPort("getCompanyWorkspaceIds");
export const countWorkspaces = fromPort("countWorkspaces");
export const countProjects = fromPort("countProjects");
export const countWorkflows = fromPort("countWorkflows");
export const turnedOnRuleWhere = fromPort("turnedOnRuleWhere");
export const countActiveWorkflowRules = fromPort("countActiveWorkflowRules");
export const countWorkflowRunsInPeriod = fromPort("countWorkflowRunsInPeriod");
export const countIntegrations = fromPort("countIntegrations");
export const countPages = fromPort("countPages");
export const countTables = fromPort("countTables");
export const countSpaces = fromPort("countSpaces");
export const countForms = fromPort("countForms");
export const countMcpConnections = fromPort("countMcpConnections");
export const countFreeOwnedCompanies = fromPort("countFreeOwnedCompanies");
export const getUsage = fromPort("getUsage");
export const assertCanCreate = fromPort("assertCanCreate");
export const assertCapability = fromPort("assertCapability");
export const countSeats = fromPort("countSeats");
export const scheduleSeatSync = fromPort("scheduleSeatSync");
export const scheduleSeatSyncForUserCompanies = fromPort("scheduleSeatSyncForUserCompanies");
export const countSeatCapAdds = fromPort("countSeatCapAdds");
export const assertSeatChargeConfirmed = fromPort("assertSeatChargeConfirmed");
export const recordBillingAudit = fromPort("recordBillingAudit");
export const checkCapabilityRunPause = fromPort("checkCapabilityRunPause");
export const notifyAutomationPausedOnce = fromPort("notifyAutomationPausedOnce");
export const allowsPendingCheckoutOnCompanyCap = fromPort("allowsPendingCheckoutOnCompanyCap");
