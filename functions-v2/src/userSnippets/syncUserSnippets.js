import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import * as logger from 'firebase-functions/logger';
import { firestore, storage } from '../firebase.js';
import { errorDetails } from '../utils.js';
import {
    ANONYMOUS_SNIPPET, SNIPPET_TARGETS, firebaseDownloadUrl, parseGsUrl, sameSnippet, snippetUpdate,
    userSnippet, userSnippetChanged,
} from './snippet.js';

const PAGE_SIZE = 300;

// A download URL for a thumbnail, for the legacy author_image_url: null when
// there is no photo (or the file is gone), undefined when it can't be worked
// out (the stored value is then left alone).
async function downloadUrlFor(thumbnail) {
    if (!thumbnail) return null;
    const location = parseGsUrl(thumbnail);
    if (!location) return undefined;
    try {
        const [metadata] = await storage.bucket(location.bucket).file(location.path).getMetadata();
        const token = metadata?.metadata?.firebaseStorageDownloadTokens?.split(',')[0];
        return token ? firebaseDownloadUrl(location.bucket, location.path, token) : undefined;
    } catch (error) {
        if (error?.code === 404) return null;
        logger.warn('Could not build a download URL for a thumbnail', { thumbnail, error: errorDetails(error) });
        return undefined;
    }
}

function targetQuery(target, uid) {
    const base = target.collectionGroup ?
        firestore.collectionGroup(target.collectionGroup) :
        firestore.collection(target.collection);
    return base.where(target.ownerField, '==', uid);
}

// Keep every copy of a user's name and photo (SNIPPET_TARGETS) up to date
// when they change their profile. The user is re-read here, so retried or
// out-of-order events write the latest values; documents already up to date
// are skipped, so a retry costs reads only.
export const syncUserSnippets = onDocumentUpdated('/users/{uid}', async (event) => {
    if (!userSnippetChanged(event.data?.before?.data(), event.data?.after?.data())) return;

    const { uid } = event.params;
    const user = await firestore.collection('users').doc(uid).get();
    if (!user.exists) return;
    const snippet = userSnippet(user.data());

    let imageUrl;
    let imageUrlKnown = false;
    const writer = firestore.bulkWriter();
    let failed = 0;
    writer.onWriteError((error) => {
        if (error.failedAttempts < 3) return true;
        failed++;
        logger.error('Error updating a user snippet', { userId: uid, path: error.documentRef?.path, error: errorDetails(error) });
        return false;
    });

    const counts = {};
    for (const target of SNIPPET_TARGETS) {
        let checked = 0;
        let updated = 0;
        let last = null;
        for (;;) {
            let page = targetQuery(target, uid).limit(PAGE_SIZE);
            if (last) page = page.startAfter(last);
            const snapshot = await page.get();
            if (snapshot.empty) break;
            if (target.legacyAuthorFields && !imageUrlKnown) {
                imageUrl = await downloadUrlFor(snippet.thumbnail);
                imageUrlKnown = true;
            }
            for (const doc of snapshot.docs) {
                checked++;
                const update = snippetUpdate(target, doc.data(), snippet, imageUrl);
                if (update) {
                    updated++;
                    writer.update(doc.ref, update).catch(() => {}); // reported by onWriteError
                }
            }
            if (snapshot.size < PAGE_SIZE) break;
            last = snapshot.docs[snapshot.size - 1];
        }
        counts[target.name] = { checked, updated };
    }
    await writer.close();
    logger.info('Synced user snippets', { userId: uid, counts, failed });
});

// Anonymous posts must not carry the author's details. The app stores
// ANONYMOUS_SNIPPET, but the released 3.0.1 app still writes the real name,
// so it is replaced as soon as the post is created. New posts are
// unapproved, so only the author and admins can read them before this runs.
async function anonymize(event) {
    const data = event.data?.data();
    if (data?.is_anonymous !== true || sameSnippet(data.user_snippet, ANONYMOUS_SNIPPET)) return;
    await event.data.ref.update({ user_snippet: { ...ANONYMOUS_SNIPPET } });
    logger.info('Removed the author snippet from an anonymous post', { path: event.data.ref.path });
}

export const anonymizePrayerRequest = onDocumentCreated('/prayer_requests/{postId}', anonymize);
export const anonymizeTestimony = onDocumentCreated('/testimonies/{postId}', anonymize);
