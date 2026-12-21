import type { FilesPort } from "../ports.js";

/** An installation can move to another domain, so its content holds paths only. */
export const communityFiles: FilesPort = {
  storesPaths: true,
  uploadBase: () => "",
};
