type Person = { id?: string | undefined; name?: string | null | undefined; email?: string | null | undefined };

/**
 * What to call somebody. The address stands beside things no more (spec 088): for a colleague without a name it comes from
 * the list of people (`useMemberNames`), which follows the right to see addresses.
 */
export function personName(person: Person | null | undefined, memberNames?: Readonly<Record<string, string>>): string {
  return person?.name || person?.email || (person?.id && memberNames?.[person.id]) || "Somebody";
}
