import { z } from "zod";
import type { AuthMessages } from "./messages.en";

export function signInFormSchema(m: AuthMessages) {
  return z.object({
    email: z.string().trim().min(1, m.fieldRequired).max(254, m.fieldTooLong).email(m.fieldEmail),
    password: z.string().min(1, m.fieldRequired).max(1024, m.fieldTooLong),
  });
}

export function secondFactorFormSchema(m: AuthMessages) {
  return z.object({
    code: z.string().min(1, m.fieldRequired).max(128, m.fieldTooLong),
  });
}

export function forgotFormSchema(m: AuthMessages) {
  return z.object({
    email: z.string().trim().min(1, m.fieldRequired).max(254, m.fieldTooLong).email(m.fieldEmail),
  });
}

export function resetFormSchema(m: AuthMessages) {
  return z
    .object({
      next: z.string().min(1, m.fieldRequired).max(1024, m.fieldTooLong),
      confirm: z.string().min(1, m.fieldRequired).max(1024, m.fieldTooLong),
    })
    .refine((data) => data.next === data.confirm, { message: m.passwordsDiffer, path: ["confirm"] });
}
