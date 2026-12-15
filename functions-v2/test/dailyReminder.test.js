import { expect } from 'chai';
import {
    DEFAULT_REMINDER_TIME, completedToday, dueRecipients, isValidReminderTime, isValidTimeZone, localDateKey,
    reminderSlot, reminderTimeOf, timeZoneOf, todaysContentIds
} from '../src/notifications/dailyReminderLogic.js';

const TZ = 'America/Toronto';

describe('dailyReminderLogic', () => {
    describe('isValidReminderTime / reminderTimeOf', () => {
        it('accepts half-hour 24-hour times', () => {
            for (const t of ['00:00', '06:30', '10:00', '19:30', '23:30']) {
                expect(isValidReminderTime(t), t).to.equal(true);
            }
        });

        it('rejects anything else', () => {
            for (const t of ['24:00', '7:00', '07:15', '07:00:00', '', null, undefined, 700, '10:00 AM']) {
                expect(isValidReminderTime(t), String(t)).to.equal(false);
            }
        });

        it('falls back to 10:00 for missing or invalid times', () => {
            expect(DEFAULT_REMINDER_TIME).to.equal('10:00');
            expect(reminderTimeOf({ daily_engagement_reminder_time: '07:30' })).to.equal('07:30');
            expect(reminderTimeOf({ daily_engagement_reminder_time: '07:15' })).to.equal('10:00');
            expect(reminderTimeOf({})).to.equal('10:00');
            expect(reminderTimeOf(null)).to.equal('10:00');
        });
    });

    describe('reminderSlot', () => {
        it('floors to the half hour in Toronto time', () => {
            // 15:00Z is 10:00 EST in winter.
            expect(reminderSlot(new Date('2026-12-14T15:00:04Z'), TZ)).to.equal('10:00');
            expect(reminderSlot(new Date('2026-12-14T15:29:59Z'), TZ)).to.equal('10:00');
            expect(reminderSlot(new Date('2026-12-14T15:30:02Z'), TZ)).to.equal('10:30');
            // 14:00Z is 10:00 EDT in summer.
            expect(reminderSlot(new Date('2026-07-01T14:00:01Z'), TZ)).to.equal('10:00');
        });

        it('uses 00 for midnight, not 24', () => {
            expect(reminderSlot(new Date('2026-12-15T05:00:00Z'), TZ)).to.equal('00:00');
        });
    });

    describe('todaysContentIds', () => {
        // Series days as the admin console writes them: midnight Toronto.
        const day = (iso, ids) => ({
            date: { toDate: () => new Date(iso) },
            content_types: ids.map((id) => ({ content_id: id, content_type: 'read' }))
        });
        const series = {
            series_content_snippet: [
                day('2026-12-14T05:00:00Z', ['mon-read', 'mon-pray']),
                day('2026-12-15T05:00:00Z', ['tue-read'])
            ]
        };

        it('returns today\'s content ids by Toronto date', () => {
            expect(todaysContentIds(series, new Date('2026-12-14T15:00:00Z'), TZ)).to.deep.equal(['mon-read', 'mon-pray']);
            // 11:30 pm Monday in Toronto is already Tuesday in UTC.
            expect(todaysContentIds(series, new Date('2026-12-15T04:30:00Z'), TZ)).to.deep.equal(['mon-read', 'mon-pray']);
            expect(todaysContentIds(series, new Date('2026-12-15T05:30:00Z'), TZ)).to.deep.equal(['tue-read']);
        });

        it('is null on days without an engagement', () => {
            expect(todaysContentIds(series, new Date('2026-12-16T15:00:00Z'), TZ)).to.equal(null);
            expect(todaysContentIds({}, new Date(), TZ)).to.equal(null);
            expect(todaysContentIds({ series_content_snippet: [day('2026-12-14T05:00:00Z', [])] },
                new Date('2026-12-14T15:00:00Z'), TZ)).to.equal(null);
        });

        it('reads plain { seconds } timestamps too', () => {
            const plain = { series_content_snippet: [{ date: { seconds: Date.parse('2026-12-14T05:00:00Z') / 1000 },
                content_types: [{ content_id: 'x' }] }] };
            expect(todaysContentIds(plain, new Date('2026-12-14T15:00:00Z'), TZ)).to.deep.equal(['x']);
        });

        it('localDateKey formats the Toronto calendar date', () => {
            expect(localDateKey(new Date('2026-12-15T04:30:00Z'), TZ)).to.equal('2026-12-14');
        });
    });

    describe('completedToday', () => {
        const today = ['mon-read', 'mon-pray'];

        it('is true when any of today\'s contents is finished', () => {
            expect(completedToday([{ content_id: 'mon-pray', is_draft: false }], today)).to.equal(true);
            expect(completedToday([{ content_id: 'mon-read' }], today)).to.equal(true);
        });

        it('ignores drafts', () => {
            expect(completedToday([{ content_id: 'mon-read', is_draft: true }], today)).to.equal(false);
        });

        it('ignores other days (catching up does not count)', () => {
            expect(completedToday([{ content_id: 'sun-read', is_draft: false }], today)).to.equal(false);
            expect(completedToday([], today)).to.equal(false);
        });
    });

    describe('time zones', () => {
        it('accepts IANA zones and rejects the rest', () => {
            expect(isValidTimeZone('America/Halifax')).to.equal(true);
            expect(isValidTimeZone('Asia/Kolkata')).to.equal(true);
            expect(isValidTimeZone('UTC')).to.equal(true);
            // Intl reads these as legacy aliases: AST is Alaska, EST is Panama.
            for (const z of ['AST', 'EST', 'Mars/Olympus', '', null, 5]) {
                expect(isValidTimeZone(z), String(z)).to.equal(false);
            }
        });

        it('falls back to the given zone', () => {
            expect(timeZoneOf({ time_zone: 'America/Halifax' }, TZ)).to.equal('America/Halifax');
            expect(timeZoneOf({ time_zone: 'Nowhere/Land' }, TZ)).to.equal(TZ);
            expect(timeZoneOf({}, TZ)).to.equal(TZ);
        });

        it('reminderSlot is the user\'s local time', () => {
            // 14:00Z on Dec 14: 9:00 in Toronto, 10:00 in Halifax, 6:00 in Vancouver.
            const now = new Date('2026-12-14T14:00:00Z');
            expect(reminderSlot(now, 'America/Halifax')).to.equal('10:00');
            expect(reminderSlot(now, 'America/Vancouver')).to.equal('06:00');
            expect(reminderSlot(now, 'America/St_Johns')).to.equal('10:30');
        });
    });

    describe('dueRecipients', () => {
        const doc = (userId, data) => ({ userId, data: { daily_engagement_reminder: true, ...data } });
        // 15:00Z on Dec 14: 10:00 in Toronto, 11:00 in Halifax.
        const now = new Date('2026-12-14T15:00:00Z');

        it('is due when the time is the current half hour in the user\'s zone', () => {
            const docs = [
                doc('toronto', { daily_engagement_reminder_time: '10:00', time_zone: TZ }),
                doc('halifax', { daily_engagement_reminder_time: '11:00', time_zone: 'America/Halifax' }),
                doc('halifax10', { daily_engagement_reminder_time: '10:00', time_zone: 'America/Halifax' }),
                doc('off', { daily_engagement_reminder: false, daily_engagement_reminder_time: '10:00' })
            ];
            expect(dueRecipients(now, docs, TZ)).to.deep.equal([
                { userId: 'toronto', timeZone: TZ },
                { userId: 'halifax', timeZone: 'America/Halifax' }
            ]);
        });

        it('no or invalid time means 10:00, no or invalid zone means Toronto', () => {
            const docs = [
                doc('legacy', {}),
                doc('badTime', { daily_engagement_reminder_time: '10:15' }),
                doc('badZone', { daily_engagement_reminder_time: '10:00', time_zone: 'AST' }),
                doc('legacyHalifax', { time_zone: 'America/Halifax' })
            ];
            expect(dueRecipients(now, docs, TZ).map((r) => r.userId)).to.deep.equal(['legacy', 'badTime', 'badZone']);
        });

        it('lists each user once', () => {
            const d = doc('a', { daily_engagement_reminder_time: '10:00' });
            expect(dueRecipients(now, [d, d], TZ)).to.have.lengthOf(1);
        });
    });

    describe('today\'s day in another zone', () => {
        const series = {
            series_content_snippet: [
                { date: { toDate: () => new Date('2026-12-14T05:00:00Z') }, content_types: [{ content_id: 'mon' }] },
                { date: { toDate: () => new Date('2026-12-15T05:00:00Z') }, content_types: [{ content_id: 'tue' }] }
            ]
        };

        it('Halifax sees the same day as Toronto', () => {
            expect(todaysContentIds(series, new Date('2026-12-14T14:00:00Z'), 'America/Halifax')).to.deep.equal(['mon']);
        });

        it('west of Toronto, the app shows the next Toronto day as today, and so does the reminder', () => {
            // Midnight Tuesday in Toronto is 9 pm Monday in Vancouver, so on
            // Monday in Vancouver the app's "today" is the day dated Tuesday.
            expect(todaysContentIds(series, new Date('2026-12-14T18:00:00Z'), 'America/Vancouver')).to.deep.equal(['tue']);
        });
    });
});
