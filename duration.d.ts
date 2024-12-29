/**
 * A duration of time. To be used for function execution timeouts, retention times of data or logs, etc.
 */
export class Duration {
  constructor(private durations: {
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
