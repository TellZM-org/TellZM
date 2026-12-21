import { confirmDiscardingUnsavedWork } from "../lib/unsaved-work";

const ENROL_PATH = "/auth/enrol-two-step";

let asking = false;
let leaving = false;
/** Where the person chose to stay: a page that keeps asking for data must not keep asking them. */
let stayedAt: string | null = null;

function isTwoStepRefusal(error: { code: string; details?: unknown }): boolean {
  const { code, details } = error;
  return (
    code === "AUTH_POLICY_VIOLATION" &&
    typeof details === "object" &&
    details !== null &&
    "control" in details &&
    details.control === "mfa"
  );
}

/** A company of this person requires two-step sign-in and this session has not shown it. */
export function onPolicyViolation(error: { code: string; details?: unknown }): void {
  if (typeof window === "undefined" || !isTwoStepRefusal(error)) return;
  const here = `${window.location.pathname}${window.location.search}`;
  if (asking || leaving || stayedAt === here || window.location.pathname === ENROL_PATH) return;

  asking = true;
  void confirmDiscardingUnsavedWork(
    "A company you belong to requires two-step sign-in. If you go on now, the changes on this page that are not saved are lost.",
    { title: "Set up two-step sign-in?", confirm: "Go on" },
  )
    .then((yes) => {
      stayedAt = yes ? null : here;
      leaving = yes;
      if (yes) window.location.assign(`${ENROL_PATH}?redirect_url=${encodeURIComponent(here)}`);
    })
    .finally(() => {
      asking = false;
    });
}
