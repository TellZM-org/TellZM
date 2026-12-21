import type { DemoPort } from "../ports.js";

export const communityDemo: DemoPort = {
  async resolveToken() {
    return null;
  },
  async isDemoUser() {
    return false;
  },
  async isDemoWorkspace() {
    return false;
  },
  demoSocketsEnabled() {
    return false;
  },
  storageLimitBytes() {
    return null;
  },
};
