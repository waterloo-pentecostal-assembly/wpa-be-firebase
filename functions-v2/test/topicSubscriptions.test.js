import { expect } from 'chai';
import { changeTopicSubscription, isPermissionDenied } from '../src/notifications/topicSubscriptions.js';

const denied = () => ({
    code: 'messaging/authentication-error',
    message: 'Permission \'cloudmessaging.topicSubscriptions.create\' denied on resource'
});
const invalid = () => ({ code: 'messaging/invalid-registration-token', message: 'Invalid token' });

// Records calls; each method answers with `results[method](tokens)`.
function fakeMessaging(results) {
    const calls = [];
    const messaging = {};
    for (const [method, answer] of Object.entries(results)) {
        messaging[method] = async (tokens, topic) => {
            calls.push({ method, tokens, topic });
            return answer(tokens);
        };
    }
    return { messaging, calls };
}

const allOk = (tokens) => ({ successCount: tokens.length, failureCount: 0, errors: [] });
const allDenied = (tokens) => ({
    successCount: 0,
    failureCount: tokens.length,
    errors: tokens.map((_, index) => ({ index, error: denied() }))
});

describe('topic subscriptions', () => {
    it('recognizes permission errors', () => {
        expect(isPermissionDenied(denied())).to.equal(true);
        expect(isPermissionDenied({ message: 'cloudmessaging.topicSubscriptions.delete denied' })).to.equal(true);
        expect(isPermissionDenied(invalid())).to.equal(false);
        expect(isPermissionDenied(undefined)).to.equal(false);
    });

    it('uses the v1 API when it works', async () => {
        const { messaging, calls } = fakeMessaging({ subscribeToTopic: allOk, subscribeToTopicLegacy: allOk });
        const result = await changeTopicSubscription(messaging, ['a', 'b'], 'new_testimony', true);
        expect(result).to.deep.equal({ successCount: 2, failureCount: 0, errors: [], legacyCount: 0 });
        expect(calls.map((c) => c.method)).to.deep.equal(['subscribeToTopic']);
    });

    it('retries tokens refused for lack of permission with the legacy API', async () => {
        const { messaging, calls } = fakeMessaging({ subscribeToTopic: allDenied, subscribeToTopicLegacy: allOk });
        const result = await changeTopicSubscription(messaging, 'tok', 'user_signup_notifications', true);
        expect(result).to.deep.equal({ successCount: 1, failureCount: 0, errors: [], legacyCount: 1 });
        expect(calls).to.deep.equal([
            { method: 'subscribeToTopic', tokens: ['tok'], topic: 'user_signup_notifications' },
            { method: 'subscribeToTopicLegacy', tokens: ['tok'], topic: 'user_signup_notifications' }
        ]);
    });

    it('unsubscribing falls back the same way', async () => {
        const { messaging, calls } = fakeMessaging({ unsubscribeFromTopic: allDenied, unsubscribeFromTopicLegacy: allOk });
        const result = await changeTopicSubscription(messaging, ['a'], 'new_forum_thread', false);
        expect(result.successCount).to.equal(1);
        expect(calls.map((c) => c.method)).to.deep.equal(['unsubscribeFromTopic', 'unsubscribeFromTopicLegacy']);
    });

    it('keeps other errors, maps legacy errors back to the original tokens', async () => {
        const { messaging, calls } = fakeMessaging({
            // a: ok, b: denied, c: invalid token, d: denied
            subscribeToTopic: () => ({
                successCount: 1,
                failureCount: 3,
                errors: [{ index: 1, error: denied() }, { index: 2, error: invalid() }, { index: 3, error: denied() }]
            }),
            // Of the retried [b, d], d is also invalid on the legacy API.
            subscribeToTopicLegacy: () => ({ successCount: 1, failureCount: 1, errors: [{ index: 1, error: invalid() }] })
        });
        const result = await changeTopicSubscription(messaging, ['a', 'b', 'c', 'd'], 't', true);
        expect(calls[1].tokens).to.deep.equal(['b', 'd']);
        expect(result.successCount).to.equal(2);
        expect(result.legacyCount).to.equal(1);
        expect(result.failureCount).to.equal(2);
        expect(result.errors.map((e) => e.index)).to.deep.equal([2, 3]);
    });

    it('without a legacy method, returns the v1 result', async () => {
        const { messaging } = fakeMessaging({ subscribeToTopic: allDenied });
        const result = await changeTopicSubscription(messaging, ['a'], 't', true);
        expect(result.failureCount).to.equal(1);
        expect(result.legacyCount).to.equal(0);
    });

    it('the installed firebase-admin still has the legacy methods', async () => {
        const { Messaging } = await import('firebase-admin/messaging');
        expect(Messaging.prototype.subscribeToTopicLegacy).to.be.a('function');
        expect(Messaging.prototype.unsubscribeFromTopicLegacy).to.be.a('function');
    });
});
