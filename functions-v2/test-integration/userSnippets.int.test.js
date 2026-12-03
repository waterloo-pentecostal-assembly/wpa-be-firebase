import { expect } from 'chai';
import { Timestamp } from 'firebase-admin/firestore';
import { addUser, change, clearFirestore, firestore } from './setup.js';
import { anonymizePrayerRequest, anonymizeTestimony, syncUserSnippets } from '../src/userSnippets/index.js';
import { ANONYMOUS_SNIPPET } from '../src/userSnippets/snippet.js';

const snip = (first_name, last_name, thumbnail = null) => ({ first_name, last_name, thumbnail });
const OLD = snip('Old', 'Name');
const NEW = snip('New', 'Name');

describe('user snippets (emulator)', () => {
    beforeEach(clearFirestore);

    describe('syncUserSnippets', () => {
        const run = (data, uid = 'u') => syncUserSnippets.run({ data, params: { uid } });
        const post = (extra = {}) => ({ user_id: 'u', request: 'Hi', date: Timestamp.now(), is_anonymous: false, is_approved: true, user_snippet: OLD, ...extra });
        const legacyAuthor = { author_id: 'u', author_name: 'Old Name', author_image_url: 'https://old.example/photo.jpg' };

        beforeEach(async () => {
            await addUser('u', { first_name: 'Old', last_name: 'Name' });
            await addUser('other');
            await firestore.doc('prayer_requests/p1').set(post());
            await firestore.doc('prayer_requests/anon').set(post({ is_anonymous: true }));
            await firestore.doc('prayer_requests/theirs').set(post({ user_id: 'other' }));
            await firestore.doc('testimonies/t1').set(post({ is_answered: false }));
            await firestore.doc('bug_reports/b1').set({ user_id: 'u', user_snippet: OLD, description: 'x' });
            await firestore.doc('forums/f1/threads/th1').set({ title: 'T', ...legacyAuthor });
            await firestore.doc('forums/f1/threads/th1/comments/c1').set({ body: 'c', ...legacyAuthor, user_snippet: OLD });
            await firestore.doc('forums/f2/threads/th2/comments/c2').set({ body: 'c', ...legacyAuthor, author_id: 'other' });
        });

        it('updates every copy of the user, and only theirs', async () => {
            const ref = firestore.doc('users/u');
            await run(await change(ref, () => ref.update({ first_name: ' New ' })));

            for (const path of ['prayer_requests/p1', 'testimonies/t1', 'bug_reports/b1']) {
                expect((await firestore.doc(path).get()).data().user_snippet, path).to.deep.equal(NEW);
            }
            expect((await firestore.doc('prayer_requests/anon').get()).data().user_snippet).to.deep.equal(ANONYMOUS_SNIPPET);
            expect((await firestore.doc('prayer_requests/theirs').get()).data().user_snippet).to.deep.equal(OLD);

            // Forum documents get the snippet and keep the legacy fields in step.
            // No photo, so the legacy image URL is cleared.
            for (const path of ['forums/f1/threads/th1', 'forums/f1/threads/th1/comments/c1']) {
                expect((await firestore.doc(path).get()).data(), path).to.include({ author_name: 'New Name', author_image_url: null });
                expect((await firestore.doc(path).get()).data().user_snippet, path).to.deep.equal(NEW);
            }
            expect((await firestore.doc('forums/f2/threads/th2/comments/c2').get()).data().author_name).to.equal('Old Name');
        });

        it('pages through more documents than one batch', async () => {
            const writer = firestore.bulkWriter();
            for (let i = 0; i < 650; i++) writer.set(firestore.doc(`forums/f1/threads/th1/comments/m${i}`), { body: 'x', ...legacyAuthor });
            await writer.close();
            const ref = firestore.doc('users/u');
            await run(await change(ref, () => ref.update({ last_name: 'Changed' })));
            const stale = await firestore.collectionGroup('comments').where('author_name', '==', 'Old Name').get();
            expect(stale.docs.map((d) => d.ref.path)).to.deep.equal(['forums/f2/threads/th2/comments/c2']);
        });

        it('writes nothing for unrelated changes, or when the copies already match', async () => {
            const ref = firestore.doc('users/u');
            const before = (await firestore.doc('prayer_requests/p1').get()).updateTime;
            await run(await change(ref, () => ref.update({ last_active: Timestamp.now(), search_tokens: ['ol'] })));
            expect((await firestore.doc('prayer_requests/p1').get()).updateTime.isEqual(before)).to.equal(true);

            await run(await change(ref, () => ref.update({ first_name: 'New' })));
            const synced = (await firestore.doc('prayer_requests/p1').get()).updateTime;
            await run({ before: { data: () => ({ first_name: 'X' }) }, after: await ref.get() });
            expect((await firestore.doc('prayer_requests/p1').get()).updateTime.isEqual(synced)).to.equal(true);
        });

        it('converges on the latest name for out-of-order events', async () => {
            const ref = firestore.doc('users/u');
            const stale = await change(ref, () => ref.update({ first_name: 'Second' }));
            const latest = await change(ref, () => ref.update({ first_name: 'Third' }));
            await run(latest);
            await run(stale);
            expect((await firestore.doc('testimonies/t1').get()).data().user_snippet.first_name).to.equal('Third');
        });
    });

    describe('anonymize', () => {
        const create = async (fn, path, data) => {
            const ref = firestore.doc(path);
            await ref.set(data);
            await fn.run({ data: await ref.get(), params: { postId: ref.id } });
            return (await ref.get()).data();
        };
        const base = { user_id: 'u', request: 'Hi', date: Timestamp.now(), is_approved: false, user_snippet: snip('Real', 'Person', 'gs://b/t.jpg') };

        it('replaces the author on anonymous posts written by old app versions', async () => {
            expect((await create(anonymizePrayerRequest, 'prayer_requests/a', { ...base, is_anonymous: true, is_answered: false })).user_snippet)
                .to.deep.equal(ANONYMOUS_SNIPPET);
            expect((await create(anonymizeTestimony, 'testimonies/a', { ...base, is_anonymous: true, is_archived: false })).user_snippet)
                .to.deep.equal(ANONYMOUS_SNIPPET);
        });

        it('leaves named posts and already-anonymous posts alone', async () => {
            expect((await create(anonymizePrayerRequest, 'prayer_requests/n', { ...base, is_anonymous: false })).user_snippet).to.deep.equal(base.user_snippet);
            const ref = firestore.doc('testimonies/done');
            await ref.set({ ...base, is_anonymous: true, user_snippet: { ...ANONYMOUS_SNIPPET } });
            const before = (await ref.get()).updateTime;
            await anonymizeTestimony.run({ data: await ref.get(), params: { postId: 'done' } });
            expect((await ref.get()).updateTime.isEqual(before)).to.equal(true);
        });
    });
});
