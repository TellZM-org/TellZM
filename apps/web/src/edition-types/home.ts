import type { Metadata } from "next";
import type { ComponentType } from "react";

export type EditionHomePage = ComponentType;

export type EditionHomePort = {
  metadata: Metadata;
  default: EditionHomePage;
};
