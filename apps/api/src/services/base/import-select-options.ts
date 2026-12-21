import type { Prisma, PrismaClient } from "@prisma/client";
import { newSelectOption, type BaseField, type FieldValue } from "@axon/shared-types";

/**
 * For an import that may add the options it misses: turns the text of choice cells into option ids and stores the
 * new options with their field. `fields` is kept up to date, so the rows after this one find them.
 */
export async function resolveImportedOptions(
  prisma: PrismaClient,
  values: Record<string, FieldValue>,
  fields: Map<string, BaseField>,
): Promise<Record<string, FieldValue>> {
  const resolved = { ...values };
  for (const [fieldId, value] of Object.entries(values)) {
    const field = fields.get(fieldId);
    const config = field?.config;
    if (!field || (config?.type !== "select" && config?.type !== "multi_select")) continue;
    // Linked options are the rows of another table: an import of this one adds none there.
    if (config.optionsMode === "linked" || (config.optionsMode === undefined && config.sourceTableId)) continue;

    const options = [...(config.options ?? [])];
    const idOf = (text: string) => {
      const known =
        options.find((option) => option.id === text) ??
        options.find((option) => option.label.toLowerCase() === text.toLowerCase());
      if (known) return known.id;
      const added = newSelectOption(text, options.length);
      options.push(added);
      return added.id;
    };
    const ids = (Array.isArray(value) ? value : [value])
      .filter((item): item is string => typeof item === "string" && item.trim() !== "")
      .map((item) => idOf(item.trim()));
    resolved[fieldId] = config.type === "select" ? (ids[0] ?? null) : ids;

    if (options.length > (config.options?.length ?? 0)) {
      const next = { ...config, options };
      fields.set(fieldId, { ...field, config: next });
      await prisma.baseField.update({ where: { id: fieldId }, data: { config: next as Prisma.InputJsonObject } });
    }
  }
  return resolved;
}
