"use client";

import type { InputHTMLAttributes } from "react";
import { useDebouncedRemoteField } from "../../hooks/useDebouncedRemoteField";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onFocus" | "onBlur"> & {
  remoteValue: string;
  onPersist: (value: string) => unknown;
};

/** A text box with its own waiting save, for rows of a list. */
export function DebouncedRemoteInput({ remoteValue, onPersist, ...input }: Props) {
  const { inputProps, saveError } = useDebouncedRemoteField({ remoteValue, onPersist });
  return (
    <>
      <input type="text" {...input} {...inputProps} />
      {saveError && (
        <span className="text-xs text-danger block mt-0.5" role="alert">
          {saveError}
        </span>
      )}
    </>
  );
}
