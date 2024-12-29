type Minute = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40 | 41 | 42 | 43 | 44 | 45 | 46 | 47 | 48 | 49 | 50 | 51 | 52 | 53 | 54 | 55 | 56 | 57 | 58 | 59;
type Hour = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23;
type DayOfMonth = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31;
type Month = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 'JAN' | 'FEB' | 'MAR' | 'APR' | 'MAY' | 'JUN' | 'JUL' | 'AUG' | 'SEP' | 'OCT' | 'NOV' | 'DEC';
type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 'SUN' | 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT';

type CronField<Value> = Value | '*' | `${Exclude<Value, string> | '*'}/${Exclude<Value, string>}` | `${Value}-${Value}` | `${Value},${Value}`;

export type Cron = {
  minute?: CronField<Minute>,
  hour?: CronField<Hour>,
  dayOfMonth?: CronField<DayOfMonth> | '?' | 'L' | `${DayOfMonth}W` | 'LW',
  month?: CronField<Month>,
  dayOfWeek?: CronField<DayOfWeek | '?' | 'L' | `${DayOfWeek}L` | `${DayOfWeek}#${1 | 2 | 3 | 4 | 5}`>,
  timezone?: string,
};

type CronString = string; //`${Cron['minute']} ${Cron['hour']} ${Cron['dayOfMonth']} ${Cron['month']} ${Cron['dayOfWeek']}`;

/**
 * Function to schedule a function to run at a specific time
 * @param fn function to run
 * @param cron cron object
 */
export function scheduled<FunctionType extends Function>(fn: FunctionType, cron: Cron | CronString): FunctionType;

/**
 * Function to run a function after creation once
 * @param fn function to run
 */
export function onCreated<FunctionType extends Function>(fn: FunctionType): FunctionType;

/**
 * Function to run a function every time the function is updated
 * @param fn function to run
 */
export function onUpdated<FunctionType extends Function>(fn: FunctionType): FunctionType;

// TODO: think of on cold start, reboot etc.
