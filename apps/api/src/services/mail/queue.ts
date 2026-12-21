import type { JobsOptions } from "bullmq";
import { emailsQueue } from "../../lib/queues.js";
import { mailNeeds } from "./transport.js";

const reported = new Set<string>();

/**
 * Hands a mail to the worker. False = nothing was queued, because this installation sends no mail;
 * whoever asked for the mail has to say so. Throws when the queue cannot be reached.
 */
export async function queueEmailJob(
  name: string,
  data: { type: string; [key: string]: unknown },
  options?: JobsOptions,
): Promise<boolean> {
  const needs = mailNeeds();
  if (needs) {
    if (!reported.has(data.type)) {
      reported.add(data.type);
      console.info(`[mail] no "${data.type}" mail: this installation sends none. Set ${needs}.`);
    }
    return false;
  }
  await emailsQueue.add(name, data, options);
  return true;
}
