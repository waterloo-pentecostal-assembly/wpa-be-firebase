// Pure logic for telling authors how moderation went (see postModeration.js).
// Kept free of Firebase so it can be unit-tested.
import { buildNotification, truncateText } from '../utils.js';

// What differs between prayer requests and testimonies.
export const POST_KINDS = {
    prayerRequest: { label: 'prayer request', typePrefix: 'prayerRequest' },
    testimony: { label: 'testimony', typePrefix: 'testimony' }
};

/**
 * How an update changed a post's moderation state, if it should be told to
 * the author:
 * - 'approved': it just became approved for the first time. Re-approval after
 *   a report (reported_by not empty) isn't announced again.
 * - 'rejected': an admin just rejected it (is_rejected turned true while not
 *   approved).
 * - null: anything else (reactions, closing, reports, edits).
 */
export const moderationOutcome = (before, after) => {
    if (!before || !after) return null;
    if (after.is_approved === true && before.is_approved !== true) {
        const reported = Array.isArray(after.reported_by) && after.reported_by.length > 0;
        return reported ? null : 'approved';
    }
    if (after.is_rejected === true && before.is_rejected !== true && after.is_approved !== true) {
        return 'rejected';
    }
    return null;
};

/**
 * The FCM message for [outcome] on a post of [kind] ('prayerRequest' or
 * 'testimony'). notificationType is e.g. prayerRequestApproved /
 * testimonyRejected; the app opens the author's own posts ("Mine").
 */
export const buildModerationNotification = (kind, outcome, post) => {
    const { label, typePrefix } = POST_KINDS[kind];
    const excerpt = truncateText(post && post.request, 80, '');
    const quoted = excerpt ? `“${excerpt}”` : '';
    if (outcome === 'approved') {
        return buildNotification({
            title: `Your ${label} was approved`,
            body: quoted ? `It's now shared with the church: ${quoted}` : 'It\'s now shared with the church.',
            notificationType: `${typePrefix}Approved`
        });
    }
    return buildNotification({
        title: `Your ${label} was not approved`,
        body: quoted ? `${quoted} won't be shared. Tap to see it.` : 'It won\'t be shared. Tap to see it.',
        notificationType: `${typePrefix}Rejected`
    });
};
