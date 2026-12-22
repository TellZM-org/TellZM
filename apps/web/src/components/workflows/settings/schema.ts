import { z } from "zod";

// What a trigger's or action's Zod schema says about one config key (spec 080, R1).
//
// The form asks the schema for the stored type, not only the field kind: a
// `members` field can hold a list of member ids (round-robin) or a list of
// recipient objects (notifications), and the kind alone cannot tell them apart.

export type StoredShape =
  | { type: "string" }
  | { type: "stringList" }
  | { type: "enum"; options: readonly string[] }
  | { type: "number" }
  | { type: "boolean" }
  | { type: "record" }
  | { type: "objectList" }
  | { type: "object" }
  | { type: "unknown" };

/** Takes off the wrappers that do not change the stored type: optional, nullable, default, refined. */
function unwrap(schema: z.core.$ZodType): z.core.$ZodType {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return unwrap(schema.unwrap());
  if (schema instanceof z.ZodDefault) return unwrap(schema.removeDefault());
  if (schema instanceof z.ZodPipe) return unwrap(schema.in instanceof z.ZodTransform ? schema.out : schema.in);
  return schema;
}

function shapeOf(schema: z.core.$ZodType): StoredShape {
  const inner = unwrap(schema);
  if (inner instanceof z.ZodString) return { type: "string" };
  if (inner instanceof z.ZodNumber) return { type: "number" };
  if (inner instanceof z.ZodBoolean) return { type: "boolean" };
  if (inner instanceof z.ZodEnum) return { type: "enum", options: inner.options.map(String) };
  if (inner instanceof z.ZodRecord) return { type: "record" };
  if (inner instanceof z.ZodArray) {
    const element = unwrap(inner.element);
    if (element instanceof z.ZodString) return { type: "stringList" };
    if (element instanceof z.ZodObject || element instanceof z.ZodDiscriminatedUnion) return { type: "objectList" };
    return { type: "unknown" };
  }
  if (inner instanceof z.ZodObject || inner instanceof z.ZodDiscriminatedUnion) return { type: "object" };
  return { type: "unknown" };
}

/**
 * The `kind` values a key allows, when the key holds a discriminated union of
 * `{ kind: … }` objects (an assignee target or a recipient), once or as a list.
 * Null for any other key.
 */
export function targetKinds(schema: z.core.$ZodType, key: string): { multiple: boolean; kinds: string[] } | null {
  const object = unwrap(schema);
  if (!(object instanceof z.ZodObject)) return null;
  const fields: Readonly<Record<string, z.core.$ZodType | undefined>> = object.shape;
  const field = fields[key];
  if (field === undefined) return null;
  const inner = unwrap(field);
  const multiple = inner instanceof z.ZodArray;
  const union = multiple ? unwrap(inner.element) : inner;
  if (!(union instanceof z.ZodDiscriminatedUnion)) return null;
  const options: readonly z.core.$ZodType[] = union.options;
  const kinds: string[] = [];
  for (const option of options) {
    if (!(option instanceof z.ZodObject)) return null;
    const kindSchema: z.core.$ZodType | undefined = option.shape.kind;
    if (kindSchema === undefined) return null;
    const literal = unwrap(kindSchema);
    if (!(literal instanceof z.ZodLiteral)) return null;
    const value: unknown = literal.value;
    if (typeof value !== "string") return null;
    kinds.push(value);
  }
  return { multiple, kinds };
}

/**
 * The stored shape of one top-level config key. `unknown` when the schema has no
 * such key as an object field (a discriminated union, for example, has none).
 */
export function shapeOfKey(schema: z.core.$ZodType, key: string): StoredShape {
  const object = unwrap(schema);
  if (!(object instanceof z.ZodObject)) return { type: "unknown" };
  const fields: Readonly<Record<string, z.core.$ZodType | undefined>> = object.shape;
  const field = fields[key];
  return field === undefined ? { type: "unknown" } : shapeOf(field);
}
