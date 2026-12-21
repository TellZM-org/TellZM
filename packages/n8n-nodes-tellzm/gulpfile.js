/* eslint-disable @typescript-eslint/no-var-requires */
const { src, dest, parallel } = require("gulp");

// Copy node + credential SVG/PNG icons into the compiled dist tree so n8n's
// canvas can render them. n8n's loader expects `dist/<path>/<name>.icon.svg`.
function copyNodeIcons() {
  return src(["nodes/**/*.{svg,png}"]).pipe(dest("dist/nodes"));
}

function copyCredentialIcons() {
  return src(["credentials/**/*.{svg,png}"]).pipe(dest("dist/credentials"));
}

exports["build:icons"] = parallel(copyNodeIcons, copyCredentialIcons);
exports.default = exports["build:icons"];
