import { expect } from 'chai';
import {
    ANONYMOUS_SNIPPET, SNIPPET_TARGETS, firebaseDownloadUrl, parseGsUrl, sameSnippet, snippetFullName, snippetUpdate,
    userSnippet, userSnippetChanged,
} from '../src/userSnippets/snippet.js';

const target = (name) => SNIPPET_TARGETS.find((t) => t.name === name);
const mary = { first_name: 'Mary', last_name: 'Smith', thumbnail: 'gs://b/users/u/thumb.jpg' };

describe('user snippets', () => {
    describe('userSnippet', () => {
        it('normalizes names and the thumbnail', () => {
            expect(userSnippet({ ...mary, first_name: ' Mary ', email: 'x', last_active: 1 })).to.deep.equal(mary);
            expect(userSnippet({})).to.deep.equal({ first_name: '', last_name: '', thumbnail: null });
            expect(userSnippet({ first_name: 'A', thumbnail: '' }).thumbnail).to.equal(null);
            expect(userSnippet(undefined)).to.deep.equal({ first_name: '', last_name: '', thumbnail: null });
            expect(snippetFullName(mary)).to.equal('Mary Smith');
            expect(snippetFullName({ first_name: 'Mary', last_name: '' })).to.equal('Mary');
        });
    });

    describe('userSnippetChanged', () => {
        it('is false when only other fields change', () => {
            expect(userSnippetChanged(mary, { ...mary, last_active: 1, search_tokens: ['ma'] })).to.equal(false);
            expect(userSnippetChanged(mary, { ...mary, first_name: ' Mary ' })).to.equal(false);
            expect(userSnippetChanged(undefined, undefined)).to.equal(false);
        });

        it('is true when the name or thumbnail changes', () => {
            expect(userSnippetChanged(mary, { ...mary, first_name: 'Maria' })).to.equal(true);
            expect(userSnippetChanged(mary, { ...mary, last_name: 'Jones' })).to.equal(true);
            expect(userSnippetChanged(mary, { ...mary, thumbnail: 'gs://b/other.jpg' })).to.equal(true);
            const { thumbnail, ...noThumb } = mary;
            expect(thumbnail).to.be.a('string');
            expect(userSnippetChanged(mary, noThumb)).to.equal(true);
            expect(userSnippetChanged(undefined, mary)).to.equal(true);
        });
    });

    describe('sameSnippet', () => {
        it('compares the three fields exactly, missing thumbnail as null', () => {
            expect(sameSnippet({ ...mary }, mary)).to.equal(true);
            expect(sameSnippet({ first_name: 'A', last_name: 'B' }, { first_name: 'A', last_name: 'B', thumbnail: null })).to.equal(true);
            expect(sameSnippet({ ...mary, thumbnail: null }, mary)).to.equal(false);
            expect(sameSnippet({ ...mary, extra: 1 }, mary)).to.equal(false);
            for (const bad of [undefined, null, 'Mary', ['Mary']]) expect(sameSnippet(bad, mary)).to.equal(false);
        });
    });

    describe('snippetUpdate', () => {
        it('writes the snippet on posts, bug reports and forum documents that differ', () => {
            const stale = { user_id: 'u', user_snippet: { ...mary, first_name: 'Old' } };
            for (const name of ['prayer_requests', 'testimonies', 'bug_reports']) {
                expect(snippetUpdate(target(name), stale, mary)).to.deep.equal({ user_snippet: mary }, name);
                expect(snippetUpdate(target(name), { user_snippet: { ...mary } }, mary)).to.equal(null, name);
            }
        });

        it('writes the placeholder, never the author, on anonymous posts', () => {
            const anonymous = { is_anonymous: true, user_snippet: { ...mary } };
            expect(snippetUpdate(target('prayer_requests'), anonymous, mary)).to.deep.equal({ user_snippet: ANONYMOUS_SNIPPET });
            expect(snippetUpdate(target('testimonies'), { is_anonymous: true, user_snippet: { ...ANONYMOUS_SNIPPET } }, mary)).to.equal(null);
            expect(ANONYMOUS_SNIPPET).to.deep.equal({ first_name: 'Anonymous', last_name: '', thumbnail: null });
            // The placeholder still has the keys the released 3.0.1 app requires.
            expect(ANONYMOUS_SNIPPET.first_name).to.be.a('string');
            expect(ANONYMOUS_SNIPPET.last_name).to.be.a('string');
            // is_anonymous only matters on posts.
            expect(snippetUpdate(target('bug_reports'), { is_anonymous: true }, mary)).to.deep.equal({ user_snippet: mary });
        });

        it('adds the snippet to legacy forum documents and keeps the flat author fields in step', () => {
            const url = 'https://firebasestorage.googleapis.com/v0/b/b/o/x?alt=media&token=t';
            const legacy = { author_id: 'u', author_name: 'Old Smith', author_image_url: 'https://old' };
            for (const name of ['threads', 'comments']) {
                expect(snippetUpdate(target(name), legacy, mary, url)).to.deep.equal({ user_snippet: mary, author_name: 'Mary Smith', author_image_url: url });
                expect(snippetUpdate(target(name), { user_snippet: { ...mary }, author_name: 'Mary Smith', author_image_url: url }, mary, url)).to.equal(null);
                // An unknown URL leaves the stored one alone; null clears it.
                expect(snippetUpdate(target(name), { ...legacy, author_name: 'Mary Smith', user_snippet: { ...mary } }, mary, undefined)).to.equal(null);
                expect(snippetUpdate(target(name), { ...legacy, author_name: 'Mary Smith', user_snippet: { ...mary } }, mary, null)).to.deep.equal({ author_image_url: null });
            }
        });

        it('covers every collection that copies the snippet', () => {
            expect(SNIPPET_TARGETS.map((t) => t.name)).to.deep.equal(['prayer_requests', 'testimonies', 'bug_reports', 'threads', 'comments']);
        });
    });

    describe('download URLs', () => {
        it('parses gs:// locations and builds the client download URL', () => {
            expect(parseGsUrl('gs://wpa.appspot.com/users/u/profile_photo/thumb_image.jpg'))
                .to.deep.equal({ bucket: 'wpa.appspot.com', path: 'users/u/profile_photo/thumb_image.jpg' });
            for (const bad of ['', 'https://x/y', 'gs://bucket', 'gs://bucket/', null]) expect(parseGsUrl(bad)).to.equal(null);
            expect(firebaseDownloadUrl('b', 'users/u/a b.jpg', 'tok'))
                .to.equal('https://firebasestorage.googleapis.com/v0/b/b/o/users%2Fu%2Fa%20b.jpg?alt=media&token=tok');
        });
    });
});
