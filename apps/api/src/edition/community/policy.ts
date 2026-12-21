import type { PolicyPort } from "../ports.js";

/** Community edition has no commercial SSO — DB ssoMode is ignored and admins cannot turn it on. */
export const communityPolicy: PolicyPort = {
  effectiveSsoMode() {
    return "off";
  },
  ssoPolicyWritable() {
    return false;
  },
  async checkSso() {
    return true;
  },
};
