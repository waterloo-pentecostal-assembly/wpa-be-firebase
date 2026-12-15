// Pure logic of the daily engagement reminder (see dailyEngagementReminder.js).
//
// Users pick a reminder time in users/{uid}/notification_settings/{id}:
//   daily_engagement_reminder       (bool)   on/off, as before
//   daily_engagement_reminder_time  (string) "HH:mm", 24-hour, on a half hour
//                                            ("07:00", "19:30"), local time
//   time_zone                       (string) IANA zone of the user's device
//                                            ("America/Halifax"); the app
//                                            updates it when the device's
//                                            zone changes (travel)
// A missing or invalid time means DEFAULT_REMINDER_TIME, and a missing or
// invalid zone means the app's zone (Toronto), so app builds that know
// neither keep getting the reminder at 10:00 Toronto time as before.

export const REMINDER_TIME_FIELD = 'daily_engagement_reminder_time';
export const REMINDER_ENABLED_FIELD = 'daily_engagement_reminder';
export const TIME_ZONE_FIELD = 'time_zone';
export const DEFAULT_REMINDER_TIME = '10:00';
export const REMINDER_SLOT_MINUTES = 30;

const TIME_PATTERN = /^([01]\d|2[0-3]):(00|30)$/;

export const isValidReminderTime = (value) => typeof value === 'string' && TIME_PATTERN.test(value);

// The time a settings doc asks for, falling back to the default.
export const reminderTimeOf = (settings) => {
    const value = settings?.[REMINDER_TIME_FIELD];
    return isValidReminderTime(value) ? value : DEFAULT_REMINDER_TIME;
};

const validZones = new Map();

// Whether `value` is an IANA zone name ("America/Halifax") Intl knows.
// Abbreviations are rejected even though Intl accepts some of them, as
// legacy aliases that mean something else ("AST" is Alaska, "EST" Panama).
// Cached: the same few zones come up for every user.
export const isValidTimeZone = (value) => {
    if (typeof value !== 'string' || !(value.includes('/') || value === 'UTC' || value === 'GMT')) return false;
    if (!validZones.has(value)) {
        let valid = true;
        try {
            new Intl.DateTimeFormat('en-CA', { timeZone: value });
        } catch {
            valid = false;
        }
        validZones.set(value, valid);
    }
    return validZones.get(value);
};

// The zone a settings doc is in, falling back to `fallback`.
export const timeZoneOf = (settings, fallback) => {
    const value = settings?.[TIME_ZONE_FIELD];
    return isValidTimeZone(value) ? value : fallback;
};

const parts = (date, timeZone, options) => Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', ...options })
        .formatToParts(date)
        .map(({ type, value }) => [type, value])
);

// Calendar date of `date` in `timeZone`, as "YYYY-MM-DD".
export const localDateKey = (date, timeZone) => {
    const { year, month, day } = parts(date, timeZone, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return `${year}-${month}-${day}`;
};

// The half-hour slot `date` falls in, in `timeZone`, as "HH:mm". The job runs
// on the hour and half hour; a run that starts a few seconds late still
// belongs to its slot.
export const reminderSlot = (date, timeZone) => {
    const { hour, minute } = parts(date, timeZone, { hour: '2-digit', minute: '2-digit' });
    const slotMinute = Math.floor(Number(minute) / REMINDER_SLOT_MINUTES) * REMINDER_SLOT_MINUTES;
    return `${hour}:${String(slotMinute).padStart(2, '0')}`;
};

const toDate = (value) => {
    if (value && typeof value.toDate === 'function') return value.toDate();
    if (value instanceof Date) return value;
    if (value && typeof value.seconds === 'number') return new Date(value.seconds * 1000);
    return null;
};

// Content ids of the series day dated today in `timeZone`: the day whose date
// falls on today's calendar date there. The app picks today's day the same
// way, in the device's zone, so this is the day the user sees as today.
// Null when today isn't a day of the series.
export const todaysContentIds = (series, now, timeZone) => {
    const days = Array.isArray(series?.series_content_snippet) ? series.series_content_snippet : [];
    const today = localDateKey(now, timeZone);
    const day = days.find((d) => {
        const date = toDate(d?.date);
        return date && localDateKey(date, timeZone) === today;
    });
    if (!day) return null;
    const ids = (Array.isArray(day.content_types) ? day.content_types : [])
        .map((c) => c?.content_id)
        .filter((id) => typeof id === 'string' && id.length > 0);
    return ids.length > 0 ? ids : null;
};

// Whether completions (plain objects) include a finished one for today's
// contents. Same rule as the app and updateProgress: a day is done when any
// of its contents has a completion that isn't a draft.
export const completedToday = (completions, contentIds) => {
    const ids = new Set(contentIds);
    return completions.some((c) => ids.has(c?.content_id) && c?.is_draft !== true);
};

// Settings docs ({ userId, data }) whose reminder is due at `now`: the
// reminder is on, and their time is the half hour `now` falls in, in their
// zone. Returns [{ userId, timeZone }], one per user.
export const dueRecipients = (now, docs, fallbackTimeZone) => {
    const users = new Map();
    const slots = new Map();
    const slotIn = (timeZone) => {
        if (!slots.has(timeZone)) slots.set(timeZone, reminderSlot(now, timeZone));
        return slots.get(timeZone);
    };
    for (const { userId, data } of docs) {
        if (users.has(userId) || data?.[REMINDER_ENABLED_FIELD] !== true) continue;
        const timeZone = timeZoneOf(data, fallbackTimeZone);
        if (reminderTimeOf(data) === slotIn(timeZone)) users.set(userId, { userId, timeZone });
    }
    return [...users.values()];
};
