/**
 * Offers and promo codes of the cloud subscriptions (spec 085). Money is in
 * minor units, percentages in basis points (12.5% = 1250).
 *
 * Every price that is shown with a discount comes from `quoteDiscount`, and
 * the length of a discount only from `offerTerm`. Do not calculate either
 * anywhere else: the amounts have to equal what the provider charges.
 */
import { z } from "zod";
import {
  BillingIntervalSchema,
  type BillingCurrency,
  type BillingInterval,
} from "./billing.js";

export const OfferKindSchema = z.enum(["PERCENT", "AMOUNT"]);
export type OfferKind = z.infer<typeof OfferKindSchema>;

export const OfferDurationSchema = z.enum(["FIRST_PAYMENT", "MONTHS", "FOREVER"]);
export type OfferDuration = z.infer<typeof OfferDurationSchema>;

export const OfferAudienceSchema = z.enum(["NEW", "EXISTING", "BOTH"]);
export type OfferAudience = z.infer<typeof OfferAudienceSchema>;

export type RedemptionStatus = "RESERVED" | "ACTIVE" | "ENDED" | "RELEASED";
export type OfferState = "DRAFT" | "SCHEDULED" | "RUNNING" | "STOPPED" | "ENDED";
export type OfferLabel = { en: string; ar: string };

/** The longest time an offer may make a subscription free (FR-006). */
export const MAX_FREE_MONTHS = 3;

// ─── ERROR CODES ──────────────────────────────────────────────

export const CODE_REFUSED = "CODE_REFUSED" as const;
export const QUOTE_CHANGED = "QUOTE_CHANGED" as const;
export const TOO_MANY_CODES = "TOO_MANY_CODES" as const;
export const QUOTES_UNAVAILABLE = "QUOTES_UNAVAILABLE" as const;
export const PAYMENT_OVERDUE = "PAYMENT_OVERDUE" as const;
export const DISCOUNT_EXISTS = "DISCOUNT_EXISTS" as const;
export const CANCELLATION_SCHEDULED = "CANCELLATION_SCHEDULED" as const;
export const CHANGE_SCHEDULED = "CHANGE_SCHEDULED" as const;
export const DISCOUNT_NOT_COVERED = "DISCOUNT_NOT_COVERED" as const;
export const OFFER_IN_USE = "OFFER_IN_USE" as const;
export const OFFER_INVALID = "OFFER_INVALID" as const;
export const OFFER_OVERLAP = "OFFER_OVERLAP" as const;
export const CODE_TAKEN = "CODE_TAKEN" as const;

export const CodeRefusalSchema = z.enum([
  "NOT_VALID",
  "EXPIRED",
  "USED_UP",
  "ALREADY_USED",
  "NEW_CUSTOMERS_ONLY",
  "EXISTING_CUSTOMERS_ONLY",
  "WRONG_PLAN",
  "WRONG_INTERVAL",
  "WRONG_CURRENCY",
]);
export type CodeRefusal = z.infer<typeof CodeRefusalSchema>;

// ─── CODES ────────────────────────────────────────────────────

// Never starts with a hyphen: a spreadsheet would read such a cell as a formula.
const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,39}$/;

/** Upper case and without spaces around it, or null when it cannot be a code. */
export function normalizePromoCode(value: string): string | null {
  const code = value.trim().toUpperCase();
  return PROMO_CODE_PATTERN.test(code) ? code : null;
}

const NewPromoCodeSchema = z
  .string()
  .max(80)
  .transform((value, ctx) => {
    const code = normalizePromoCode(value);
    if (code === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A code has 3 to 40 letters, digits or hyphens",
      });
      return z.NEVER;
    }
    return code;
  });

// ─── OFFERS ───────────────────────────────────────────────────

/** The form of an offer. The rules between the fields are in `offerProblems`. */
export const OfferShapeSchema = z.object({
  name: z.string().trim().min(1).max(80),
  labelEn: z.string().trim().min(1).max(60),
  labelAr: z.string().trim().min(1).max(60),
  kind: OfferKindSchema,
  percentBp: z.number().int().min(100).max(10000).multipleOf(100).nullable(),
  amountUsd: z.number().int().min(1).max(100_000_000).nullable(),
  amountSar: z.number().int().min(1).max(100_000_000).nullable(),
  duration: OfferDurationSchema,
  months: z.number().int().min(1).max(12).nullable(),
  planKeys: z.array(z.string().min(1)).min(1).max(20),
  intervals: z.array(BillingIntervalSchema).min(1).max(2),
  audience: OfferAudienceSchema,
  automatic: z.boolean(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().nullable(),
});
export type OfferInput = z.infer<typeof OfferShapeSchema>;

export type OfferProblem =
  | "PERCENT_REQUIRED"
  | "AMOUNT_REQUIRED"
  | "MONTHS_REQUIRED"
  | "MONTHS_NOT_ALLOWED"
  | "FREE_TOO_LONG"
  | "AMOUNT_MONTHS_YEARLY"
  | "AUTOMATIC_NEEDS_END"
  | "AUTOMATIC_EXISTING"
  | "END_BEFORE_START"
  | "PLAN_NOT_COVERED"
  | "OVERLAP";

type OfferRule = Pick<
  OfferInput,
  "kind" | "percentBp" | "amountUsd" | "amountSar" | "duration" | "months"
>;

/** Why an offer cannot be saved, as far as that needs no prices. */
export function offerProblems(
  offer: OfferRule &
    Pick<OfferInput, "intervals" | "audience" | "automatic" | "startsAt" | "endsAt">,
): OfferProblem[] {
  const problems: OfferProblem[] = [];
  const yearly = offer.intervals.includes("YEAR");
  if (offer.kind === "PERCENT" && offer.percentBp === null) problems.push("PERCENT_REQUIRED");
  if (offer.kind === "AMOUNT" && offer.amountUsd === null && offer.amountSar === null) {
    problems.push("AMOUNT_REQUIRED");
  }
  if (offer.duration === "MONTHS" && offer.months === null) problems.push("MONTHS_REQUIRED");
  if (offer.duration !== "MONTHS" && offer.months !== null) problems.push("MONTHS_NOT_ALLOWED");
  if (
    offer.kind === "PERCENT" &&
    offer.percentBp === 10000 &&
    (offer.duration === "FOREVER" ||
      (offer.duration === "MONTHS" && (offer.months ?? 0) > MAX_FREE_MONTHS) ||
      (offer.duration === "FIRST_PAYMENT" && yearly))
  ) {
    problems.push("FREE_TOO_LONG");
  }
  if (offer.kind === "AMOUNT" && offer.duration === "MONTHS" && yearly) {
    problems.push("AMOUNT_MONTHS_YEARLY");
  }
  if (offer.automatic && offer.endsAt === null) problems.push("AUTOMATIC_NEEDS_END");
  if (offer.automatic && offer.audience === "EXISTING") problems.push("AUTOMATIC_EXISTING");
  if (offer.endsAt !== null && Date.parse(offer.endsAt) <= Date.parse(offer.startsAt)) {
    problems.push("END_BEFORE_START");
  }
  return problems;
}

export type SeatPrice = {
  planKey: string;
  interval: BillingInterval;
  currency: BillingCurrency;
  unitAmount: number;
};

/** The refusals that need prices: a fixed amount that makes one seat free for too long. */
export function offerPriceProblems(
  offer: OfferRule & Pick<OfferInput, "planKeys" | "intervals">,
  prices: SeatPrice[],
): OfferProblem[] {
  if (offer.kind !== "AMOUNT") return [];
  const free = prices.some((price) => {
    if (!offer.planKeys.includes(price.planKey) || !offer.intervals.includes(price.interval)) {
      return false;
    }
    const term = offerTerm(offer, price.interval);
    if (!term) return false;
    const amount = price.currency === "USD" ? term.amountUsd : term.amountSar;
    const months = term.couponMonths ?? Number.POSITIVE_INFINITY;
    return amount !== null && amount >= price.unitAmount && months > MAX_FREE_MONTHS;
  });
  return free ? ["FREE_TOO_LONG"] : [];
}

export const OfferInputSchema = OfferShapeSchema.superRefine((offer, ctx) => {
  for (const problem of offerProblems(offer)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [], message: problem });
  }
});

/** Every field optional. The service checks the merged offer with `offerProblems`. */
export const OfferUpdateSchema = OfferShapeSchema.partial();
export type OfferUpdate = z.infer<typeof OfferUpdateSchema>;

export const PromoCodeInputSchema = z.object({
  /** Without it a code is generated. */
  code: NewPromoCodeSchema.optional(),
  endsAt: z.string().datetime().nullable().optional(),
  maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  companyId: z.string().min(1).nullable().optional(),
});
export type PromoCodeInput = z.infer<typeof PromoCodeInputSchema>;

export const MAX_CODES_PER_BATCH = 500;

export const PromoCodeBatchSchema = z.object({
  count: z.number().int().min(1).max(MAX_CODES_PER_BATCH),
  prefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/)
    .optional(),
  endsAt: z.string().datetime().nullable().optional(),
});
export type PromoCodeBatchInput = z.infer<typeof PromoCodeBatchSchema>;

// ─── AMOUNTS AND DATES ────────────────────────────────────────

export type OfferTerm = {
  percentBp: number | null;
  amountUsd: number | null;
  amountSar: number | null;
  /** How long the coupon runs; null = no end. */
  couponMonths: number | null;
  /** How many payments are lower; null = all. */
  discountedPayments: number | null;
};

/**
 * What an offer gives on a billing cycle, or null when it does not cover it.
 * A discount for some months of a yearly subscription is their share of the
 * year, taken off the one yearly payment.
 */
export function offerTerm(offer: OfferRule, interval: BillingInterval): OfferTerm | null {
  const value = {
    percentBp: offer.kind === "PERCENT" ? offer.percentBp : null,
    amountUsd: offer.kind === "AMOUNT" ? offer.amountUsd : null,
    amountSar: offer.kind === "AMOUNT" ? offer.amountSar : null,
  };
  if (offer.duration === "FOREVER") {
    return { ...value, couponMonths: null, discountedPayments: null };
  }
  if (offer.duration === "FIRST_PAYMENT") {
    return { ...value, couponMonths: interval === "MONTH" ? 1 : 12, discountedPayments: 1 };
  }
  const months = offer.months ?? 0;
  if (interval === "MONTH") {
    return { ...value, couponMonths: months, discountedPayments: months };
  }
  if (value.percentBp === null) return null;
  return {
    ...value,
    percentBp: yearlyShare(value.percentBp, months),
    couponMonths: 12,
    discountedPayments: 1,
  };
}

/** `months` of a year at this percentage, as a percentage of the whole year. */
export function yearlyShare(percentBp: number, months: number): number {
  return Math.round((percentBp * months) / 12);
}

/**
 * What a running discount becomes when the company changes from monthly to
 * yearly. The first yearly payment only covers the time to the anniversary of
 * the subscription (proven, research R13), so the discounted months that are
 * left are spread over those months. If they do not fit, the payment at the
 * anniversary gets the same share.
 *
 * `monthsToAnniversary` counts the running month too: 12 in the first month of
 * the subscription, 1 in the last one before the anniversary.
 */
export function termAfterSwitchToYearly(
  offer: OfferRule,
  remaining: number,
  monthsToAnniversary: number,
): OfferTerm | null {
  const term = offerTerm(offer, "YEAR");
  if (!term || term.couponMonths === null) return term;
  // One month less than the period has left, so that the coupon is over before its end.
  const onePayment = monthsToAnniversary - 1;
  if (offer.duration !== "MONTHS" || offer.percentBp === null) {
    // A coupon runs for a month at least, so in the last month it also lowers the
    // payment at the anniversary. The part before it is less than a month.
    return onePayment > 0
      ? { ...term, couponMonths: onePayment }
      : { ...term, couponMonths: 1, discountedPayments: 2 };
  }
  const fits = remaining <= onePayment;
  const months = fits ? monthsToAnniversary : monthsToAnniversary + 12;
  return {
    ...term,
    percentBp: Math.round((offer.percentBp * remaining) / months),
    couponMonths: fits ? onePayment : monthsToAnniversary,
    discountedPayments: fits ? 1 : 2,
  };
}

export type DiscountQuote = { subtotal: number; discount: number; total: number };

/** The provider rounds half a minor unit up, on the whole line and not per seat. */
export function quoteDiscount(input: {
  unitAmount: number;
  quantity: number;
  percentBp: number | null;
  amountOff: number | null;
}): DiscountQuote {
  const subtotal = input.unitAmount * input.quantity;
  let discount = 0;
  if (input.percentBp !== null) {
    discount = Math.floor((subtotal * input.percentBp + 5000) / 10000);
  } else if (input.amountOff !== null) {
    discount = input.amountOff;
  }
  discount = Math.min(discount, subtotal);
  return { subtotal, discount, total: subtotal - discount };
}

/**
 * `count` billing cycles later. `anchorDay` is the day of the month the
 * subscription renews on; a shorter month uses its last day (31 January,
 * 28 February, 31 March).
 */
export function addBillingCycles(
  from: Date,
  interval: BillingInterval,
  count: number,
  anchorDay: number = from.getUTCDate(),
): Date {
  const month = from.getUTCMonth() + (interval === "MONTH" ? count : count * 12);
  const lastDay = new Date(Date.UTC(from.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      from.getUTCFullYear(),
      month,
      Math.min(anchorDay, lastDay),
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
    ),
  );
}

/** The first payment at full price, counted from the first discounted one. */
export function fullPriceFrom(
  firstDiscountedPayment: Date,
  interval: BillingInterval,
  discountedPayments: number | null,
  anchorDay?: number,
): Date | null {
  if (discountedPayments === null) return null;
  return addBillingCycles(firstDiscountedPayment, interval, discountedPayments, anchorDay);
}

/** The first renewal, from `nextRenewal` on, that is not before `moment`. */
export function renewalAtOrAfter(
  nextRenewal: Date,
  interval: BillingInterval,
  moment: Date,
  anchorDay?: number,
): Date {
  let renewal = nextRenewal;
  for (let count = 1; renewal.getTime() < moment.getTime() && count <= 1200; count++) {
    renewal = addBillingCycles(nextRenewal, interval, count, anchorDay);
  }
  return renewal;
}

/** Discounted renewals from `nextRenewal` up to, not including, the first full one. */
export function remainingDiscountedRenewals(
  nextRenewal: Date,
  interval: BillingInterval,
  firstFullPayment: Date,
  anchorDay?: number,
): number {
  let count = 0;
  while (
    count < 1200 &&
    addBillingCycles(nextRenewal, interval, count, anchorDay).getTime() < firstFullPayment.getTime()
  ) {
    count++;
  }
  return count;
}

// ─── COMPANY ROUTES ───────────────────────────────────────────

const EnteredCodeSchema = z.string().trim().min(1).max(80);

export const QuotesInputSchema = z.object({ code: EnteredCodeSchema.optional() });
export type QuotesInput = z.infer<typeof QuotesInputSchema>;

export type BillingQuote = {
  planKey: string;
  interval: BillingInterval;
  currency: BillingCurrency;
  seats: number;
  /** Per billing period, before tax. */
  listAmount: number;
  firstPayment: number;
  discount: null | {
    source: "CODE" | "AUTOMATIC";
    label: OfferLabel;
    /** Null: as long as the subscription. */
    discountedPayments: number | null;
    fullPriceFrom: string | null;
  };
  /** A valid code that does not fit this combination. */
  codeRefusal: CodeRefusal | null;
};

export type CompanyQuotes = {
  code:
    | null
    | { code: string; valid: true; label: OfferLabel }
    | { code: string; valid: false; reason: CodeRefusal };
  quotes: BillingQuote[];
};

export const DiscountPreviewInputSchema = z.object({ code: EnteredCodeSchema });
export type DiscountPreviewInput = z.infer<typeof DiscountPreviewInputSchema>;

export type DiscountPreview = {
  label: OfferLabel;
  nextPayment: {
    at: string;
    amount: number;
    /** Without any discount. */
    amountWithout: number;
    currency: BillingCurrency;
  };
  fullPriceFrom: string | null;
  replaces: null | {
    label: OfferLabel | null;
    endsAt: string | null;
    nextPaymentAmount: number;
    fullPriceFrom: string | null;
  };
  /** True: a planned cancellation is withdrawn. */
  keepsSubscription: boolean;
};

export const DiscountApplyInputSchema = z.object({
  code: EnteredCodeSchema,
  replaceCurrent: z.boolean().optional(),
  keepSubscription: z.boolean().optional(),
});
export type DiscountApplyInput = z.infer<typeof DiscountApplyInputSchema>;

export const IntervalChangeInputSchema = z.object({ interval: BillingIntervalSchema });
export type IntervalChangeInput = z.infer<typeof IntervalChangeInputSchema>;

/** The running discount as every member of the company sees it. */
export type CompanyBillingDiscount = {
  label: OfferLabel | null;
  percentBp: number | null;
  amount: number | null;
  endsAt: string | null;
  fullPriceFrom: string | null;
  /**
   * Per billing period for the present seats, before tax. Null when the period
   * was paid with a share of the discount that is no longer known: the last
   * weeks of a year after a change from monthly.
   */
  currentAmount: number | null;
  /** The running period was paid without it; `currentAmount` starts with the next payment. */
  startsNextPayment: boolean;
  fullAmount: number;
  /** Null: not an offer of ours, for example set by support. */
  planKeys: string[] | null;
  intervals: BillingInterval[] | null;
};

// ─── PUBLIC ───────────────────────────────────────────────────

export type PublicPlanOffer = {
  interval: BillingInterval;
  label: OfferLabel;
  percentBp: number | null;
  amounts: { USD?: number; SAR?: number };
  /** Per seat, only for a percentage. */
  offerPrices: { USD?: number; SAR?: number };
  duration: OfferDuration;
  months: number | null;
  endsAt: string;
  audience: OfferAudience;
};

// ─── ADMINISTRATION ───────────────────────────────────────────

export type OfferFigures = {
  uses: number;
  /** Uses whose subscription still pays, also after the discount ended. */
  paying: number;
  discount: { USD: number; SAR: number };
  paid: { USD: number; SAR: number };
};

export type AdminOffer = OfferInput & {
  id: string;
  state: OfferState;
  publishedAt: string | null;
  stoppedAt: string | null;
  createdAt: string;
  /** True: only labels, name and end can change. */
  inUse: boolean;
  figures: OfferFigures;
};

export type AdminPromoCode = {
  id: string;
  code: string;
  endsAt: string | null;
  maxUses: number | null;
  company: { id: string; name: string | null } | null;
  batchId: string | null;
  stoppedAt: string | null;
  createdAt: string;
  figures: OfferFigures;
};

export type AdminOfferDetail = { offer: AdminOffer; codes: AdminPromoCode[] };

export type OfferExampleRow = {
  planKey: string;
  interval: BillingInterval;
  currency: BillingCurrency;
  seats: number;
  listAmount: number;
  firstPayment: number;
  discountedPayments: number | null;
};

export type OfferExample = { problems: OfferProblem[]; rows: OfferExampleRow[] };
