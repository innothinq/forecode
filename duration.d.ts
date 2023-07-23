/**
 * A duration of time. To be used for function execution timeouts, retention times of data or logs, etc.
 */
export class Duration {
  constructor({
    years,
    months,
    days,
    weeks,
    hours,
    minutes,
    seconds,
    millis
  }: {
    years?: number
    months?: number
    days?: number
    weeks?: number
    hours?: number
    minutes?: number
    seconds?: number
    millis?: number
  });
}
