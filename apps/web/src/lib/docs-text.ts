import { promises as fs } from "node:fs";
import path from "node:path";
import { docsTexts } from "@edition/docs-texts";

/** Server only. An unknown name is an error, so that nobody ever reads a placeholder. */
export function fillDocsText(text: string): string {
  const texts = new Map<string, string>(Object.entries(docsTexts()));
  return text.replace(/\{\{docs\.([^}]*)\}\}/g, (_, name: string) => {
    const value = texts.get(name);
    if (value === undefined) throw new Error(`The documentation has no text "${name}"`);
    return value;
  });
}

export async function readDocsPage(page: { file: string }): Promise<string> {
  return fillDocsText(await fs.readFile(path.join(process.cwd(), page.file), "utf-8"));
}
