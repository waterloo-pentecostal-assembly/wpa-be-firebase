import { expect } from 'chai';
import { Timestamp } from 'firebase-admin/firestore';
import { addUser, clearFirestore, firestore, fcm, resetFcm, sentTo } from './setup.js';
import { runDailyReminders } from '../src/notifications/dailyEngagementReminder.js';

// Monday Dec 14, 2026 in Toronto (EST, UTC-5).
const at = (torontoTime, date = '2026-12-14') => new Date(`${date}T${torontoTime}:00-05:00`);
const midnight = (date) => Timestamp.fromDate(new Date(`${date}T00:00:00-05:00`));
const HALIFAX = 'America/Halifax';

const addSeries = () => firestore.collection('bible_series').doc('s1').set({
    title: '1 & 2 Corinthians', is_active: true, is_visible: true, start_date: midnight('2026-12-13'),
    series_content_snippet: [
        { date: midnight('2026-12-13'), content_types: [{ content_id: 'sun-read', content_type: 'read' }] },
        { date: midnight('2026-12-14'), content_types: [
            { content_id: 'mon-read', content_type: 'read' }, { content_id: 'mon-pray', content_type: 'pray' }] }
    ]
});

const complete = (uid, contentId, extra = {}) => firestore.collection('completions').add({
    user_id: uid, series_id: 's1', content_id: contentId, is_draft: false, is_on_time: true,
    completion_date: Timestamp.now(), ...extra
});

// Settings with the reminder on; time and zone only when given.
const on = (time, timeZone) => {
    const settings = { daily_engagement_reminder: true };
    if (time !== undefined) settings.daily_engagement_reminder_time = time;
    if (timeZone !== undefined) settings.time_zone = timeZone;
    return settings;
};

describe('dailyEngagementReminder (emulator)', () => {
    beforeEach(async () => {
        resetFcm();
        await clearFirestore();
        await addSeries();
    });

    it('reminds users whose time is the current half hour', async () => {
        await addUser('early', {}, { settings: on('07:30') });
        await addUser('late', {}, { settings: on('19:00') });
        await addUser('off', {}, { settings: { daily_engagement_reminder: false, daily_engagement_reminder_time: '07:30' } });

        const counts = await runDailyReminders(at('07:30'));
        expect(counts).to.include({ due: 1, sent: 1 });
        expect(sentTo('early')).to.have.lengthOf(1);
        const [message] = fcm.sent;
        expect(message.notification).to.deep.equal({
            title: 'Daily Engagement Reminder',
            body: 'Don\'t forget to engage with 1 & 2 Corinthians today!'
        });
        expect(message.data).to.include({ notificationType: 'dailyEngagementReminder', bibleSeriesId: 's1' });
        expect(message.topic).to.equal(undefined);

        resetFcm();
        await runDailyReminders(at('19:00'));
        expect(fcm.sent.map((m) => m.tokens)).to.deep.equal([['tok_late']]);
    });

    it('uses the user\'s time zone: 8:00 in Halifax is 7:00 in Toronto', async () => {
        await addUser('halifax', {}, { settings: on('08:00', HALIFAX) });
        await addUser('toronto', {}, { settings: on('08:00', 'America/Toronto') });

        await runDailyReminders(at('07:00'));
        expect(fcm.sent.map((m) => m.tokens)).to.deep.equal([['tok_halifax']]);

        resetFcm();
        await runDailyReminders(at('08:00'));
        expect(fcm.sent.map((m) => m.tokens)).to.deep.equal([['tok_toronto']]);
    });

    it('follows the user when their time zone changes (travel)', async () => {
        const ref = await addUser('traveller', {}, { settings: on('08:00', 'America/Toronto') });
        await ref.collection('notification_settings').doc('settings').update({ time_zone: HALIFAX });

        expect(await runDailyReminders(at('08:00'))).to.equal(null);
        expect(await runDailyReminders(at('07:00'))).to.include({ sent: 1 });
    });

    it('no time or zone (older builds) means 10:00 Toronto time', async () => {
        await addUser('ten', {}, { settings: on('10:00') });
        await addUser('legacy', {}, { settings: on(undefined) });
        await addUser('bad', {}, { settings: on('10:15', 'AST') });
        await addUser('other', {}, { settings: on('08:00') });

        const counts = await runDailyReminders(at('10:00'));
        expect(counts).to.include({ due: 3, sent: 3 });
        expect(fcm.sent.flatMap((m) => m.tokens).sort()).to.deep.equal(['tok_bad', 'tok_legacy', 'tok_ten']);
    });

    it('skips users who already did today\'s engagement, not those catching up', async () => {
        await addUser('done', {}, { settings: on('10:00') });
        await addUser('catchup', {}, { settings: on('10:00') });
        await addUser('draft', {}, { settings: on('10:00') });
        await complete('done', 'mon-pray');
        await complete('catchup', 'sun-read');
        await complete('draft', 'mon-read', { is_draft: true });

        const counts = await runDailyReminders(at('10:00'));
        expect(counts).to.include({ due: 3, alreadyDone: 1, sent: 2 });
        expect(sentTo('done')).to.have.lengthOf(0);
        expect(sentTo('catchup')).to.have.lengthOf(1);
        expect(sentTo('draft')).to.have.lengthOf(1);
    });

    it('sends nothing on days without an engagement', async () => {
        await addUser('u', {}, { settings: on('10:00') });
        expect(await runDailyReminders(at('10:00', '2026-12-16'))).to.include({ due: 1, noEngagementToday: 1, sent: 0 });
        expect(fcm.sent).to.have.lengthOf(0);
    });

    it('counts users without devices', async () => {
        await addUser('nodev', {}, { settings: on('10:00'), tokens: [] });
        expect(await runDailyReminders(at('10:00'))).to.include({ sent: 0, noDevices: 1 });
    });
});
