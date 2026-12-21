import type { CompaniesPort } from "../ports.js";

export const communityCompanies: CompaniesPort = {
  companyLimit: () => 1,
  createsCompanyForNewUser: () => false,
};
