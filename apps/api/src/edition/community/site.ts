import type { SitePort } from "../ports.js";

export const communitySite: SitePort = {
  async onUserSeen(_prisma, _user, _headerValue) {
    // Nothing is remembered about where a person came from.
  },
};
