"use client";

import { product } from "@edition/product";
import { getRuntimeConfig } from "../../lib/runtime-config";

/** At the foot of the pages that everybody can open. */
export function SourceCodeLink() {
  if (!product.offersSource) return null;
  return (
    <footer className="pb-6 text-center text-xs">
      <a href={getRuntimeConfig().sourceUrl} target="_blank" rel="noopener noreferrer" className="text-text-muted hover:text-text">
        Source code
      </a>
    </footer>
  );
}
