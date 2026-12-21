const fs = require("node:fs");
const path = require("node:path");
const { buildSecurityHeaders } = require("./security-headers");

const cloudEditionDir = path.join(__dirname, "src", "cloud", "edition");
const cloudPresent = fs.existsSync(cloudEditionDir);

if (process.env.TELLZM_REQUIRE_EDITION === "cloud") {
  if (!cloudPresent) {
    throw new Error(
      "TELLZM_REQUIRE_EDITION=cloud requires apps/web/src/cloud/edition; the folder is missing.",
    );
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output only for the self-hosted image (docker/web.Dockerfile), which also has the
  // start command that belongs to it: `node apps/web/server.js`. The cloud containers start with
  // `next start`, which does not work with this output. The two must always change together.
  ...(process.env.NEXT_STANDALONE === "1" ? { output: "standalone" } : {}),
  transpilePackages: ["@axon/shared-types", "@axon/page-doc", "@axon/db", "@axon/ui"],
  experimental: {
    // Next 14 runs instrumentation.ts (spec 078 T106) only behind this flag.
    // It is stable in Next 15 — remove it when the web app upgrades.
    instrumentationHook: true,
    // The packages of the monorepo lie outside this folder.
    ...(process.env.NEXT_STANDALONE === "1"
      ? {
          outputFileTracingRoot: path.join(__dirname, "../.."),
          // Read while the server runs, so the build cannot see that they are needed.
          outputFileTracingIncludes: { "/docs/**": ["./content/docs/**/*.md"] },
        }
      : {}),
  },
  // Security headers (spec 078 T184, research R43).
  async headers() {
    return buildSecurityHeaders();
  },
};

module.exports = cloudPresent
  ? require("./src/cloud/next-sentry-wrap.js").wrapWithSentryWhenEnabled(nextConfig, process.env)
  : nextConfig;
