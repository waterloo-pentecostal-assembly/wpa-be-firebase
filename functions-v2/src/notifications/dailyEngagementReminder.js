import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as logger from 'firebase-functions/logger';
import { firestore } from '../firebase.js';
import { getActiveBibleSeries, sendToUser } from '../helpers.js';
import { APP_TIME_ZONE, buildNotification, errorDetails, mapWithConcurrency } from '../utils.js';
import {
    REMINDER_ENABLED_FIELD, REMINDER_TIME_FIELD, TIME_ZONE_FIELD, completedToday, dueRecipients,
    todaysContentIds
} from './dailyReminderLogic.js';

const SEND_CONCURRENCY = 10;

// Every opted-in user's reminder settings. Users are in different zones, so
// whose half hour it is can't be a query; this reads one small doc per
// opted-in user per run (only the fields the reminder needs).
const enabledSettings = async () => {
    const snapshot = await firestore.collectionGroup('notification_settings')
        .where(REMINDER_ENABLED_FIELD, '==', true)
        .select(REMINDER_ENABLED_FIELD, REMINDER_TIME_FIELD, TIME_ZONE_FIELD)
        .get();
    return snapshot.docs.map((doc) => ({
        // users/{uid}/notification_settings/{id}
        userId: doc.ref.parent.parent.id,
        data: doc.data()
    }));
};

// Whether the user has finished any of today's contents. Not filtered on
// is_draft in the query: completedToday ignores drafts.
const didTodaysEngagement = async (userId, contentIds) => {
    const snapshot = await firestore.collection('completions')
        .where('user_id', '==', userId)
        .where('content_id', 'in', contentIds)
        .get();
    return completedToday(snapshot.docs.map((doc) => doc.data()), contentIds);
};

export const buildDailyReminder = (seriesId, seriesTitle) => buildNotification({
    title: 'Daily Engagement Reminder',
    body: `Don't forget to engage with ${seriesTitle || 'the series'} today!`,
    notificationType: 'dailyEngagementReminder',
    data: { bibleSeriesId: seriesId }
});

// Every half hour: remind the users whose chosen time it is in their own time
// zone, if the active series has an engagement on their today, unless they've
// already done it. Catching up on another day doesn't count. This is one run
// at `now`; it returns the counts it logs (null when nobody is due).
export const runDailyReminders = async (now) => {
    const seriesDoc = await getActiveBibleSeries();
    if (!seriesDoc) return null;
    const series = seriesDoc.data();

    const due = dueRecipients(now, await enabledSettings(), APP_TIME_ZONE);
    if (due.length === 0) return null;

    // "Today" depends on the zone; work it out once per zone.
    const todayIn = new Map();
    const contentIdsFor = (timeZone) => {
        if (!todayIn.has(timeZone)) todayIn.set(timeZone, todaysContentIds(series, now, timeZone));
        return todayIn.get(timeZone);
    };

    const message = buildDailyReminder(seriesDoc.id, series.title);
    const counts = { due: due.length, noEngagementToday: 0, alreadyDone: 0, sent: 0, noDevices: 0, failures: 0 };
    await mapWithConcurrency(due, SEND_CONCURRENCY, async ({ userId, timeZone }) => {
        try {
            const contentIds = contentIdsFor(timeZone);
            if (!contentIds) {
                counts.noEngagementToday++;
                return;
            }
            if (await didTodaysEngagement(userId, contentIds)) {
                counts.alreadyDone++;
                return;
            }
            const result = await sendToUser(userId, null, message);
            if (result.tokens === 0) counts.noDevices++;
            else counts.sent++;
            counts.failures += result.failureCount;
        } catch (error) {
            counts.failures++;
            logger.error('Error sending daily engagement reminder', { userId, timeZone, error: errorDetails(error) });
        }
    });
    logger.info('Daily engagement reminders', { seriesId: seriesDoc.id, ...counts });
    return counts;
};

export const dailyEngagementReminder = onSchedule({
    schedule: '0,30 * * * *',
    timeZone: APP_TIME_ZONE,
    timeoutSeconds: 300
}, async () => {
    await runDailyReminders(new Date());
});
