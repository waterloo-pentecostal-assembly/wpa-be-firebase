import { expect } from 'chai';
import { buildModerationNotification, moderationOutcome } from '../src/notifications/moderationNotifications.js';

describe('moderationNotifications', () => {
    describe('moderationOutcome', () => {
        const pending = { is_approved: false, request: 'r' };

        it('is approved the first time a post is approved', () => {
            expect(moderationOutcome(pending, { ...pending, is_approved: true })).to.equal('approved');
            expect(moderationOutcome(pending, { ...pending, is_approved: true, reported_by: [] })).to.equal('approved');
        });

        it('approval after a report is not announced again', () => {
            const reported = { ...pending, reported_by: ['u2'] };
            expect(moderationOutcome(reported, { ...reported, is_approved: true })).to.equal(null);
        });

        it('approving a previously rejected post is announced as approved', () => {
            const rejected = { ...pending, is_rejected: true };
            expect(moderationOutcome(rejected, { ...pending, is_approved: true })).to.equal('approved');
        });

        it('is rejected when an admin rejects it', () => {
            expect(moderationOutcome(pending, { ...pending, is_rejected: true })).to.equal('rejected');
        });

        it('a reported post that is then rejected is rejected', () => {
            const reported = { ...pending, reported_by: ['u2'] };
            expect(moderationOutcome(reported, { ...reported, is_rejected: true })).to.equal('rejected');
        });

        it('ignores other updates', () => {
            const approved = { ...pending, is_approved: true };
            expect(moderationOutcome(approved, { ...approved, prayed_by: ['u2'] })).to.equal(null);
            expect(moderationOutcome(approved, { ...approved, is_answered: true })).to.equal(null);
            expect(moderationOutcome(approved, { ...approved, is_approved: false, reported_by: ['u2'] })).to.equal(null);
            const rejected = { ...pending, is_rejected: true };
            expect(moderationOutcome(rejected, { ...rejected })).to.equal(null);
            expect(moderationOutcome(approved, { ...approved, is_rejected: true })).to.equal(null);
        });

        it('ignores creates and deletes', () => {
            expect(moderationOutcome(undefined, { is_approved: true })).to.equal(null);
            expect(moderationOutcome(pending, undefined)).to.equal(null);
        });
    });

    describe('buildModerationNotification', () => {
        it('approved prayer request', () => {
            const m = buildModerationNotification('prayerRequest', 'approved', { request: 'Pray for my mom' });
            expect(m.notification).to.deep.equal({
                title: 'Your prayer request was approved',
                body: 'It\'s now shared with the church: “Pray for my mom”'
            });
            expect(m.data.notificationType).to.equal('prayerRequestApproved');
            expect(m.topic).to.equal(undefined);
        });

        it('rejected testimony', () => {
            const m = buildModerationNotification('testimony', 'rejected', { request: 'God is good' });
            expect(m.notification).to.deep.equal({
                title: 'Your testimony was not approved',
                body: '“God is good” won\'t be shared. Tap to see it.'
            });
            expect(m.data.notificationType).to.equal('testimonyRejected');
        });

        it('truncates long posts and copes with a missing text', () => {
            const long = buildModerationNotification('prayerRequest', 'approved', { request: 'x'.repeat(200) });
            expect(long.notification.body.length).to.be.lessThan(130);
            expect(long.notification.body).to.contain('...”');
            const none = buildModerationNotification('testimony', 'rejected', {});
            expect(none.notification.body).to.equal('It won\'t be shared. Tap to see it.');
        });
    });
});
