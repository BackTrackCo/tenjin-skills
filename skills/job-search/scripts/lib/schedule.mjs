// How often the skill searches, and the period that the positions count belongs to.
// A frequency is stored as an interval. The three older values stay as names for their intervals, so a saved profile still
// reads: `daily` is 24 hours, `twice_daily` 12 and `weekly` 168. Any other interval is stored as `every_<minutes>m`, from every
// hour to every 30 days (`every_180m` is every 3 hours).
export const FREQUENCIES = ['daily', 'twice_daily', 'weekly'];
const HOUR = 3600000;
const MINUTE = 60000;
export const INTERVAL_MS = { daily: 24 * HOUR, twice_daily: 12 * HOUR, weekly: 168 * HOUR };
export const MIN_INTERVAL_MS = HOUR;
export const MAX_INTERVAL_MS = 30 * 24 * HOUR;

const CUSTOM = /^every_(\d{1,6})m$/;
// The interval of a stored frequency, in milliseconds, or null when it is not one.
export function intervalMsOf(freq) {
  if (Object.prototype.hasOwnProperty.call(INTERVAL_MS, freq)) return INTERVAL_MS[freq];
  const m = typeof freq === 'string' ? CUSTOM.exec(freq) : null;
  if (!m) return null;
  const ms = Number(m[1]) * MINUTE;
  return ms >= MIN_INTERVAL_MS && ms <= MAX_INTERVAL_MS ? ms : null;
}
export const isFrequency = (freq) => intervalMsOf(freq) !== null;

// What the person types: a stored name, or "every 3 hours", "3h", "90m" (too short), "2 days", "2d", "twice a day", "every hour".
// Returns the stored frequency, or null when the words name no interval from every hour to every 30 days.
export function parseInterval(text) {
  const t = String(text === undefined || text === null ? '' : text).trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!t) return null;
  if (t === 'daily' || t === 'every day' || t === 'once a day' || t === 'a day') return 'daily';
  if (t === 'twice daily' || t === 'twice a day') return 'twice_daily';
  if (t === 'hourly' || t === 'every hour') return 'every_60m';
  if (t === 'weekly' || t === 'every week' || t === 'once a week' || t === 'a week') return 'weekly';
  const stored = /^every (\d{1,6})m$/.exec(t);
  let minutes = null;
  if (stored) minutes = Number(stored[1]);
  else {
    const times = /^(\d+|once|twice|three times|four times) (?:times )?(?:a|per) (day|hour|week)$/.exec(t);
    const every = /^(?:every )?(?:(\d+(?:\.\d+)?) ?)?(h|hr|hrs|hour|hours|m|min|mins|minute|minutes|d|day|days|w|week|weeks)$/.exec(t);
    if (times) {
      const n = { once: 1, twice: 2, 'three times': 3, 'four times': 4 }[times[1]] ?? Number(times[1]);
      const span = { hour: 60, day: 1440, week: 10080 }[times[2]];
      if (n > 0) minutes = span / n;
    } else if (every) {
      const n = every[1] === undefined ? 1 : Number(every[1]);
      const unit = every[2][0];
      minutes = n * (unit === 'm' ? 1 : unit === 'h' ? 60 : unit === 'd' ? 1440 : 10080);
    }
  }
  if (minutes === null || !Number.isFinite(minutes) || !Number.isInteger(minutes)) return null;
  const ms = minutes * MINUTE;
  if (ms < MIN_INTERVAL_MS || ms > MAX_INTERVAL_MS) return null;
  const name = Object.keys(INTERVAL_MS).find((k) => INTERVAL_MS[k] === ms);
  return name || `every_${minutes}m`;
}

export const frequencyOf = (profile) => {
  const f = profile && profile.frequency;
  return isFrequency(f) ? f : 'daily';
};

// "every 3 hours", "twice a day": the interval in words, for the price lines and the questions.
export function intervalWords(freq) {
  if (freq === 'daily') return 'once a day';
  if (freq === 'twice_daily') return 'twice a day';
  if (freq === 'weekly') return 'once a week';
  const ms = intervalMsOf(freq);
  if (ms === null) return 'once a day';
  const minutes = ms / MINUTE;
  const unit = (n, one, many) => `every ${n === 1 ? one : `${n} ${many}`}`;
  if (minutes % 10080 === 0) return unit(minutes / 10080, 'week', 'weeks');
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'day', 'days');
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour', 'hours');
  return `every ${minutes} minutes`;
}

// A search is due 4 hours before its interval ends (a sixth of the interval when that is shorter, so 2 hours for a twice-a-day search),
// and always when it is past due by 2 hours (half the interval when that is shorter). A daily search before its morning hour waits for
// it, as before.
// The lead before an interval ends when the next run is due: 4 hours, or a sixth of the interval when that is shorter.
export const dueLead = (interval) => Math.min(4 * HOUR, interval / 6);
// A daily source (Hacker News, the YC role pages) is due once the time since its last read reaches the interval less that lead.
export const sourceDue = (lastAtMs, now, frequency) => now - lastAtMs >= (intervalMsOf(frequency) ?? INTERVAL_MS.daily) - dueLead(intervalMsOf(frequency) ?? INTERVAL_MS.daily);
export function searchIsDue({ lastAt, now, frequency = 'daily', hour = 7 }) {
  if (lastAt === null || lastAt === undefined) return true;
  const interval = intervalMsOf(frequency) ?? INTERVAL_MS.daily;
  const elapsed = now - lastAt;
  const lead = dueLead(interval);
  const grace = Math.min(2 * HOUR, interval / 2);
  if (elapsed >= interval + grace) return true;
  if (elapsed < interval - lead) return false;
  return frequency === 'daily' ? new Date(now).getHours() >= hour : true;
}

// The start of the current period, in local time: midnight (daily), midnight or noon (twice a day), Monday midnight (weekly). Any other
// interval is cut from local midnight: an interval of a day or less that divides the day starts its windows there; a longer one counts
// whole local days from a Monday.
export function periodStart(now, frequency = 'daily') {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  if (frequency === 'twice_daily') d.setHours(d.getHours() >= 12 ? 12 : 0);
  else if (frequency === 'daily' || frequency === 'weekly' || intervalMsOf(frequency) === null) d.setHours(0);
  else {
    const ms = intervalMsOf(frequency);
    const t = new Date(now);
    const midnight = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
    const epochMonday = new Date(1970, 0, 5).getTime(); // a Monday, local midnight
    // An interval that does not divide a day, or that is not whole days, is stepped exactly from that Monday, so every window is as long as the
    // stated interval ("three times a week" is 56 hours, "every 10 hours" is 10).
    const DAY_MS = 24 * HOUR;
    const divides = ms <= DAY_MS && DAY_MS % ms === 0;
    if (!divides && ms % DAY_MS !== 0) return epochMonday + Math.floor((now - epochMonday) / ms) * ms;
    if (ms <= DAY_MS) return midnight + Math.floor((now - midnight) / ms) * ms;
    const days = Math.round(ms / DAY_MS);
    const dayNumber = Math.round((midnight - epochMonday) / (24 * HOUR));
    const startDay = dayNumber - (((dayNumber % days) + days) % days);
    const s = new Date(epochMonday);
    s.setDate(s.getDate() + startDay);
    return s.getTime();
  }
  if (frequency === 'weekly') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}
