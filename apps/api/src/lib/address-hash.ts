import { createHash } from "node:crypto";

/** Names the address a delivery was queued for. The address itself can hold a password and stays out of the queue. */
export const addressHash = (url: string): string => createHash("sha256").update(url).digest("hex");
