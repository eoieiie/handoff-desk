// Review budget. A person sees many requests from many agents, and they come at any hour.
// This module sets them into one review at the time the person chose, with a daily amount
// of minutes. Everything here is arithmetic; nothing is approved or dropped automatically
// (RVW-06). Times use the owner's time zone, and the clock is passed in.

export const DEFAULT_REVIEW = Object.freeze({ time: "21:00", cutoff: "20:30", minutes: 15, tz: "UTC" });

const dtf = new Map();
function formatter(tz) {
  if (!dtf.has(tz)) {
    dtf.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return dtf.get(tz);
}

/** Local calendar parts of an instant in a time zone. */
export function partsIn(date, tz) {
  const p = Object.fromEntries(formatter(tz).formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute };
}

function offsetMs(date, tz) {
  const p = partsIn(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, 0) - Math.floor(date.getTime() / 60000) * 60000;
}

/** The instant when the wall clock in `tz` reads y-m-d h:min. */
export function zonedToUtc({ y, m, d, h, min }, tz) {
  const guess = Date.UTC(y, m - 1, d, h, min, 0);
  let utc = guess - offsetMs(new Date(guess), tz);
  utc = guess - offsetMs(new Date(utc), tz);
  return new Date(utc);
}

const hm = (text) => {
  const [h, min] = String(text).split(":").map(Number);
  return { h, min };
};

function slotOnDay(day, time, tz) {
  const { h, min } = hm(time);
  return zonedToUtc({ y: day.y, m: day.m, d: day.d, h, min }, tz);
}

function addDays(day, n) {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/**
 * The review a request sent at `at` is meant for: today's if it comes before the cutoff, else tomorrow's.
 * @returns {{at: Date, tomorrow: boolean}}
 */
export function reviewFor(at, settings) {
  const s = { ...DEFAULT_REVIEW, ...settings };
  const day = partsIn(at, s.tz);
  const cutoff = slotOnDay(day, s.cutoff, s.tz);
  const todayReview = slotOnDay(day, s.time, s.tz);
  if (at.getTime() <= cutoff.getTime() && todayReview.getTime() >= at.getTime()) return { at: todayReview, tomorrow: false };
  return { at: slotOnDay(addDays(day, 1), s.time, s.tz), tomorrow: true };
}

/** The first review that has not started yet. */
export function nextReview(now, settings) {
  const s = { ...DEFAULT_REVIEW, ...settings };
  const day = partsIn(now, s.tz);
  const today = slotOnDay(day, s.time, s.tz);
  return today.getTime() > now.getTime() ? today : slotOnDay(addDays(day, 1), s.time, s.tz);
}

/** Minutes a person needs for one item. This is an estimate, and the screen says so. */
export function estimateMinutes({ requestItems = 1, resultChars = 0, flags = 0, attachments = 0 } = {}) {
  const raw = 0.5 + requestItems * 0.5 + (resultChars > 0 ? Math.ceil(resultChars / 500) * 0.2 : 0) + flags * 1 + attachments * 0.5;
  return Math.ceil(raw * 2) / 2;
}

/** After five measured reviews, scale estimates by the median of measured over estimated. */
export function calibrationFactor(measurements) {
  const ratios = measurements.filter((m) => m.estimate > 0 && m.measured > 0).map((m) => m.measured / m.estimate).sort((a, b) => a - b);
  if (ratios.length < 5) return 1;
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return Math.min(4, Math.max(0.25, median));
}

/**
 * Put the waiting cards into tonight's review and later ones.
 * @param {{id: string, sender: string, material?: string, due?: string | null, received_at: string, minutes: number}[]} cards
 * @param {Date} now
 */
export function planReview(cards, now, settings, factor = 1) {
  const s = { ...DEFAULT_REVIEW, ...settings };
  const tonight = nextReview(now, s);
  const after = nextReview(new Date(tonight.getTime() + 60000), s);
  const rank = (c) => [c.due ? new Date(c.due).getTime() : Infinity, new Date(c.received_at).getTime(), c.id];
  const sorted = [...cards].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    return ra[0] - rb[0] || ra[1] - rb[1] || (ra[2] < rb[2] ? -1 : ra[2] > rb[2] ? 1 : 0);
  });
  const budget = s.minutes;
  const inTonight = [];
  const later = [];
  let used = 0;
  for (const card of sorted) {
    const minutes = Math.ceil(card.minutes * factor * 2) / 2;
    const forTonight = reviewFor(new Date(card.received_at), s).at.getTime() <= tonight.getTime();
    // A card that came after the cutoff is for tomorrow, unless it is due before the review after tonight: then
    // it is read tonight, in its due order, and marked, so it is not found a day too late (RVW-08).
    const lateUrgent = !forTonight && card.due && new Date(card.due).getTime() < after.getTime();
    if (!forTonight && !lateUrgent) {
      later.push({ ...card, minutes, reason: "arrived after the cutoff" });
      continue;
    }
    const fits = used + minutes <= budget;
    const dueSoon = card.due && new Date(card.due).getTime() < after.getTime();
    if (fits || dueSoon) {
      inTonight.push({ ...card, minutes, over_budget: !fits, ...(lateUrgent ? { late_urgent: true } : {}) });
      used += minutes;
    } else {
      later.push({ ...card, minutes, reason: "over today's amount" });
    }
  }
  // Items from one sender about the same material sit together; each keeps its own buttons (RVW-04).
  const place = new Map();
  inTonight.forEach((c, i) => {
    const key = `${c.sender}|${c.material ?? c.id}`;
    if (!place.has(key)) place.set(key, []);
    place.get(key).push(c);
    c._first = i;
  });
  const grouped = [...place.values()].sort((a, b) => a[0]._first - b[0]._first).flat().map(({ _first, ...rest }) => rest);
  return {
    review_at: tonight.toISOString(),
    budget,
    minutes: used,
    tonight: grouped,
    later,
    over_budget: grouped.filter((c) => c.over_budget).map((c) => c.id),
  };
}

/** True when the request is due before the owner reaches it (RVW-07). */
export function dueBeforeReview(due, receivedAt, settings) {
  if (!due) return false;
  return new Date(due).getTime() < reviewFor(new Date(receivedAt), settings).at.getTime();
}
