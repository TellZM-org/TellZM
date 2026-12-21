/**
 * What an app wire takes from the event that started it: a name for the thing it
 * makes, and the dates of a calendar event.
 *
 * A wire names the form fields in its settings (`title_field`, `date_field`,
 * `end_date_field`). A wire without them takes `title` or `name`, else the first
 * text a person typed, and the first date they gave.
 */
type Payload = Record<string, unknown>;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function day(value: unknown): string | null {
  const given = text(value);
  return given !== null && ISO_DAY.test(given) && !Number.isNaN(Date.parse(given)) ? given : null;
}

/** The answer in the form field that the wire's settings name under `setting`. */
function answerIn(payload: Payload, config: Payload, setting: string): unknown {
  const field = config[setting];
  return typeof field === "string" ? payload[field] : undefined;
}

/** A form's answers in the order they were given; nothing for other events, whose payload is ids. */
function answers(payload: Payload): unknown[] {
  const values = payload["values"];
  return typeof values === "object" && values !== null && !Array.isArray(values) ? Object.values(values) : [];
}

export function titleFromTrigger(payload: Payload, config: Payload): string | null {
  return (
    text(answerIn(payload, config, "title_field")) ??
    text(payload["title"]) ??
    text(payload["name"]) ??
    text(answers(payload).find((value) => text(value) !== null && day(value) === null))
  );
}

export function startDateFromTrigger(payload: Payload, config: Payload): string | null {
  return (
    day(answerIn(payload, config, "date_field")) ??
    day(payload["launch_date"]) ??
    day(payload["date"]) ??
    day(answers(payload).find((value) => day(value) !== null))
  );
}

export function endDateFromTrigger(payload: Payload, config: Payload): string | null {
  return day(answerIn(payload, config, "end_date_field"));
}
