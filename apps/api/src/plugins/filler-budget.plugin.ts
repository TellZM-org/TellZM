import { AsyncLocalStorage } from "node:async_hooks";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { fillerBudget, setFillerBudgetSource, type FillerBudget } from "@axon/page-doc";

// Spec 079 T097 fix round 5 (A): one budget of filler cells for everything one
// request normalises. The page format fills the short rows of a table with
// empty cells, and limits that for one table; a request of many small tables
// asked for all of them at once (40 blocks of 3 kB became 43 MB and 17 s on
// the API's only thread). The format shares one budget between the blocks
// normalised together (`FILLER_BUDGET` of @axon/page-doc), and asks here which
// budget is in hand: the one of the request being served, whichever route,
// service or assistant tool does the work, and across its awaits.
//
// Work that is no request (the live document's load and projection, a worker)
// has no budget here; the services that read or write a whole page there name
// their own (`sharingFillers`), which also comes first inside a request.

const requestBudget = new AsyncLocalStorage<FillerBudget>();

setFillerBudgetSource(() => requestBudget.getStore() ?? null);

async function fillerBudgetPlugin(fastify: FastifyInstance): Promise<void> {
  // `done` is called inside `run`, so the handler and everything it awaits see this request's budget.
  fastify.addHook("preHandler", (_request, _reply, done) => {
    requestBudget.run(fillerBudget(), done);
  });
}

// fastify-plugin: the hook applies to every route of the root instance, as security-headers.plugin.ts does.
export default fp(fillerBudgetPlugin, { name: "filler-budget" });
