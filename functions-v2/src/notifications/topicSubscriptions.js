// Topic (un)subscription with a fallback to the legacy Instance ID API.
//
// firebase-admin 14 moved subscribeToTopic / unsubscribeFromTopic from the
// Instance ID API (iid.googleapis.com) to the FCM v1 registrations API, which
// needs the IAM permissions cloudmessaging.topicSubscriptions.create / .delete.
// Without them every token fails with messaging/authentication-error
// ("Permission 'cloudmessaging.topicSubscriptions.create' denied"), so devices
// never join any topic and topic notifications reach no one, while sending
// still reports success.
//
// Tokens the v1 API refuses for lack of permission are retried with the legacy
// API (subscribeToTopicLegacy / unsubscribeFromTopicLegacy, still in
// firebase-admin 14). Once the service account has the permissions, the v1
// call succeeds and the fallback is never used.

const ACTIONS = {
    true: { v1: 'subscribeToTopic', legacy: 'subscribeToTopicLegacy' },
    false: { v1: 'unsubscribeFromTopic', legacy: 'unsubscribeFromTopicLegacy' }
};

// Whether an FCM error means the credentials may not manage subscriptions.
export const isPermissionDenied = (error) => error?.code === 'messaging/authentication-error' ||
    /cloudmessaging\.topicSubscriptions/.test(error?.message ?? '');

/**
 * Subscribes (or unsubscribes) `tokens` to `topic`, falling back to the legacy
 * API for tokens the v1 API refuses for lack of permission.
 *
 * @param {import('firebase-admin/messaging').Messaging} messaging
 * @param {string|string[]} tokens
 * @param {string} topic
 * @param {boolean} subscribe
 * @returns {Promise<{ successCount: number, failureCount: number,
 *   errors: { index: number, error: object }[], legacyCount: number }>}
 *   `errors[].index` refers to `tokens`; `legacyCount` is how many succeeded through the fallback
 */
export const changeTopicSubscription = async (messaging, tokens, topic, subscribe) => {
    const list = Array.isArray(tokens) ? tokens : [tokens];
    const { v1, legacy } = ACTIONS[subscribe === true];
    const first = await messaging[v1](list, topic);
    const denied = first.errors.filter((e) => isPermissionDenied(e.error));
    if (!denied.length || typeof messaging[legacy] !== 'function') {
        return { ...first, legacyCount: 0 };
    }

    const retryTokens = denied.map((e) => list[e.index]);
    const retry = await messaging[legacy](retryTokens, topic);
    const retryErrors = retry.errors.map((e) => ({ index: denied[e.index].index, error: e.error }));
    const otherErrors = first.errors.filter((e) => !isPermissionDenied(e.error));
    const errors = [...otherErrors, ...retryErrors].sort((a, b) => a.index - b.index);
    return {
        successCount: first.successCount + retry.successCount,
        failureCount: errors.length,
        errors,
        legacyCount: retry.successCount
    };
};
