"use client";

import { useId, useState } from "react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { Input } from "../../components/ui/Input";
import type { EditionAuthLocale } from "../../edition-types/auth";
import { messagesFor } from "./messages";

type PasswordFieldProps = {
  locale: EditionAuthLocale;
  label: string;
  autoComplete: "current-password" | "new-password";
  error?: string;
  registration: UseFormRegisterReturn<string>;
};

export function PasswordField({ locale, label, autoComplete, error, registration }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const messages = messagesFor(locale);
  const { ref, ...rest } = registration;
  const inputId = useId();

  return (
    <div className="relative">
      <Input
        id={inputId}
        label={label}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        error={error}
        className="pe-24"
        ref={ref}
        {...rest}
      />
      <button
        type="button"
        aria-controls={inputId}
        className="absolute end-2 top-5 h-[38px] px-2 text-xs text-text-muted hover:text-text"
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? messages.hidePassword : messages.showPassword}
      </button>
    </div>
  );
}
