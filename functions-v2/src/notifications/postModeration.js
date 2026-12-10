import * as logger from 'firebase-functions/logger';
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { sendToUser } from '../helpers.js';
import { errorDetails } from '../utils.js';
import { buildModerationNotification, moderationOutcome } from './moderationNotifications.js';

// Tells the author when an admin approves or rejects their prayer request or
// testimony. These are replies to something the author submitted, so they go
// to all the author's devices regardless of notification settings.
const notifyAuthor = (kind) => async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    const outcome = moderationOutcome(before, after);
    if (!outcome || typeof after.user_id !== 'string' || !after.user_id) return;

    try {
        await sendToUser(after.user_id, null, buildModerationNotification(kind, outcome, after));
    } catch (error) {
        logger.error('Error sending moderation notification', {
            kind, outcome, postId: event.params.documentId, error: errorDetails(error)
        });
    }
};

export const prayerRequestModerated = onDocumentUpdated('/prayer_requests/{documentId}', notifyAuthor('prayerRequest'));
export const testimonyModerated = onDocumentUpdated('/testimonies/{documentId}', notifyAuthor('testimony'));
