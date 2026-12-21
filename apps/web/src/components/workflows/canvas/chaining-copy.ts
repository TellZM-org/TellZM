// The words of the "also run when a workflow makes the change" switch (spec 080, T087). Both the
// trigger's settings panel and the outline's rule row show this switch, so both read it from here:
// one name and one explanation for the same flag.

export const CHAINING_LABEL = "Also run when a workflow makes the change";

export const CHAINING_HELP =
  "Off: changes made by other workflows don't start this rule. On: they do, up to 5 workflows in a row. A workflow never starts itself again.";
