import type { workflowV2 } from "@axon/shared-types";
import type { StoredShape } from "../schema";

/** What every field component receives from the settings form. */
export type FieldProps = {
  /** The DOM id of the field's control; its label and problem text are tied to it. */
  id: string;
  field: workflowV2.FieldDescriptor;
  /** The stored value of this key. */
  value: unknown;
  /** The stored type of this key, from the trigger's or action's schema. */
  shape: StoredShape;
  /** The first problem to show under the field: a server error, or a client check. */
  problem: string | undefined;
  onChange: (next: unknown) => void;
  readOnly: boolean;
  /** The placeholder paths the trigger offers, plus the steps before this one. Undefined: not known. */
  placeholders: readonly string[] | undefined;
};
