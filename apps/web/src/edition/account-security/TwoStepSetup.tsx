"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { AuthTotpConfirmResponse, AuthTotpStartResponse } from "@axon/shared-types";
import { Loader2 } from "lucide-react";
import { api } from "../../lib/api-client";
import { Input } from "../../components/ui/Input";
import { Button } from "../../components/ui/Button";
import { copyToClipboard } from "../../lib/copy-to-clipboard";
import { PasswordField } from "../auth-screens/PasswordField";
import { messagesFor } from "../auth-screens/messages";
import { apiRefusalMessage } from "./api-errors";
import { TotpQr } from "./TotpQr";
import { groupBase32 } from "./format-secret";
import { RecoveryCodes } from "./RecoveryCodes";

const locale = "en" as const;
const messages = messagesFor(locale);

type Step = "password" | "scan" | "recovery";

type TwoStepSetupProps = {
  passwordIntro: string;
  onDone: () => void;
  /** Offered until two-step is on; after that the recovery codes must be seen. */
  onCancel?: () => void;
};

export function TwoStepSetup({ passwordIntro, onDone, onCancel }: TwoStepSetupProps) {
  const [step, setStep] = useState<Step>("password");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [totp, setTotp] = useState<AuthTotpStartResponse | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [keyCopyHint, setKeyCopyHint] = useState<string | null>(null);

  const passwordSchema = z.object({
    password: z.string().min(1, messages.fieldRequired).max(1024, messages.fieldTooLong),
  });
  const codeSchema = z.object({
    code: z.string().min(1, messages.fieldRequired).max(32, messages.fieldTooLong),
  });

  const passwordForm = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
  });
  const codeForm = useForm<z.infer<typeof codeSchema>>({
    resolver: zodResolver(codeSchema),
  });

  useEffect(() => {
    if (step === "scan") codeForm.setFocus("code");
  }, [codeForm, step]);

  const startTotp = passwordForm.handleSubmit(async ({ password }) => {
    setFormError(null);
    setSubmitting(true);
    try {
      const data = await api.post<AuthTotpStartResponse>("/auth/totp/start", { password });
      passwordForm.reset({ password: "" });
      setTotp(data);
      setStep("scan");
    } catch (err) {
      setFormError(apiRefusalMessage(err));
      passwordForm.setFocus("password");
    } finally {
      setSubmitting(false);
    }
  });

  const confirmTotp = codeForm.handleSubmit(async ({ code }) => {
    setFormError(null);
    setSubmitting(true);
    try {
      const data = await api.post<AuthTotpConfirmResponse>("/auth/totp/confirm", { code });
      setTotp(null);
      setRecoveryCodes(data.recoveryCodes);
      setStep("recovery");
    } catch (err) {
      setFormError(apiRefusalMessage(err));
      codeForm.setFocus("code");
    } finally {
      setSubmitting(false);
    }
  });

  const cancel = onCancel ? (
    <Button type="button" variant="secondary" disabled={submitting} onClick={onCancel} className="w-full">
      Cancel
    </Button>
  ) : null;

  if (step === "password") {
    return (
      <form onSubmit={startTotp} className="space-y-3 max-w-sm">
        <p className="text-sm text-text-muted">{passwordIntro}</p>
        {formError ? (
          <p className="text-sm text-danger" role="alert">
            {formError}
          </p>
        ) : null}
        <PasswordField
          locale={locale}
          label={messages.passwordLabel}
          autoComplete="current-password"
          error={passwordForm.formState.errors.password?.message}
          registration={passwordForm.register("password")}
        />
        <Button type="submit" disabled={submitting} className="w-full">
          {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
          Continue
        </Button>
        {cancel}
      </form>
    );
  }

  if (step === "scan" && totp) {
    return (
      <div className="space-y-4 max-w-md">
        {formError ? (
          <p className="text-sm text-danger" role="alert">
            {formError}
          </p>
        ) : null}
        <p className="text-sm text-text-muted">
          Scan this picture in your authenticator app, or enter the key manually.
        </p>
        <div className="flex flex-col items-center gap-3">
          <TotpQr otpauthUri={totp.otpauthUri} label="Two-step sign-in setup QR code" />
          <SecretKey
            secret={totp.secretBase32}
            copyHint={keyCopyHint}
            onCopy={async () => {
              const result = await copyToClipboard(() => totp.secretBase32.replace(/\s+/g, ""));
              setKeyCopyHint(result.message);
            }}
          />
        </div>
        <form onSubmit={confirmTotp} className="space-y-3">
          <Input
            label={messages.appCodeLabel}
            autoComplete="one-time-code"
            inputMode="numeric"
            error={codeForm.formState.errors.code?.message}
            {...codeForm.register("code")}
          />
          <Button type="submit" disabled={submitting} className="w-full">
            {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
            Verify code
          </Button>
          {cancel}
        </form>
      </div>
    );
  }

  if (step === "recovery" && recoveryCodes) {
    return (
      <RecoveryCodes
        codes={recoveryCodes}
        onClose={() => {
          setRecoveryCodes(null);
          codeForm.reset();
          onDone();
        }}
      />
    );
  }

  return null;
}

function SecretKey({
  secret,
  copyHint,
  onCopy,
}: {
  secret: string;
  copyHint: string | null;
  onCopy: () => void;
}) {
  const grouped = groupBase32(secret);
  return (
    <div className="w-full text-center">
      <p className="text-xs text-text-muted mb-1">Setup key</p>
      <code className="text-sm font-mono text-text break-all">{grouped}</code>
      <button type="button" className="block mx-auto mt-2 text-xs text-accent hover:underline" onClick={() => void onCopy()}>
        Copy key
      </button>
      {copyHint ? (
        <p className="text-xs text-text-muted mt-1" role="status">
          {copyHint}
        </p>
      ) : null}
    </div>
  );
}
