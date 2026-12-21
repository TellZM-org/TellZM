"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { forwardRef, type ComponentProps, type RefObject } from "react";
import { useDialogRestoreFocus } from "./useDialogRestoreFocus";

type DialogContentProps = ComponentProps<typeof Dialog.Content> & {
  /** Focus here when the opener is no longer in the document (e.g. its row was removed). */
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
};

/** Dialog.Content that returns focus to the control that opened the dialog. */
export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  { restoreFocusFallbackRef, onCloseAutoFocus, ...props },
  ref,
) {
  const { onCloseAutoFocus: restoreFocus } = useDialogRestoreFocus(restoreFocusFallbackRef);
  return (
    <Dialog.Content
      ref={ref}
      {...props}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (!event.defaultPrevented) restoreFocus(event);
      }}
    />
  );
});
