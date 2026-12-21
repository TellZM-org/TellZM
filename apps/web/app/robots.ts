import type { MetadataRoute } from "next";
import { robotsForEdition } from "@edition/site";
import { getSiteOrigin } from "../src/lib/site-url";

export default function robots(): MetadataRoute.Robots {
  return robotsForEdition(getSiteOrigin());
}
