import { z } from "zod";
import { configField, defineAction } from "../define.js";
import { LongTemplateSchema, ResponsePathSchema, describeAddress } from "./common.js";

// Web requests (contracts/catalogue.md "Other actions", research R17). The run goes
// through `safeRequest` with a 10 s timeout and a 256 KiB response cap; those limits
// live in the API, not in this schema. Header values are stored encrypted by the API.

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/** An HTTP header name is a token (RFC 7230). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** An address must be http or https (scheme in any case), or start with a placeholder. */
const ADDRESS_START = /^(https?:\/\/|\{\{)/i;

/** Headers the transport sets itself, or that change how the connection is framed. Refused in any case. */
export const FORBIDDEN_HEADER_NAMES: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
  "proxy-authorization",
  "te",
  "trailer",
]);

const LINE_BREAK = /[\r\n]/;

export const HeaderSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(128)
    .regex(HEADER_NAME, "Use a valid HTTP header name")
    .refine((name) => !FORBIDDEN_HEADER_NAMES.has(name.toLowerCase()), "The transport sets this header itself"),
  value: z
    .string()
    .max(4096)
    .refine((value) => !LINE_BREAK.test(value), "A header value cannot contain a line break"),
});

export const httpRequest = defineAction({
  type: "http.request",
  label: "Call a web address",
  category: "http",
  configSchema: z
    .object({
      method: z.enum(HTTP_METHODS),
      // A URL template: http or https, or a placeholder for the whole address.
      url: z
        .string()
        .min(1)
        .max(2000)
        .refine((url) => ADDRESS_START.test(url), "Use an http or https address"),
      headers: z.array(HeaderSchema).max(20).optional(),
      // A string template for the request body.
      body: LongTemplateSchema.optional(),
      // Paths into a JSON answer that later steps may read as `steps.<stepId>.body.<path>`.
      responsePaths: z.array(ResponsePathSchema).max(20).optional(),
    })
    .superRefine((config, ctx) => {
      if (config.method === "GET" && config.body !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["body"],
          message: "A GET request has no body",
        });
      }
    }),
  configFields: [
    configField("method", "Method", "choice", true),
    configField("url", "Address", "templateText", true),
    // Header values may hold placeholders, so the field is templated.
    { ...configField("headers", "Headers", "keyValue", false), templated: true },
    { ...configField("body", "Body", "longTemplateText", false), escape: "json" },
    configField("responsePaths", "Answer paths to keep", "text", false),
  ],
  outsideEffect: true,
  describe: (config) => `Call the web address “${describeAddress(config.url)}” with ${config.method}`,
});
