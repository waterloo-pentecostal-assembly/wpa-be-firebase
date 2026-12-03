// The standard copy of a user's display data kept on documents they own, so
// lists can show names and avatars without reading users/{uid}:
//
//   user_snippet: { first_name: string, last_name: string, thumbnail: string|null }
//
// thumbnail is users/{uid}.thumbnail (a gs:// location); readers turn it into
// a download URL. Contract and the list of collections:
// wpa-be-app docs/firestore/user_snippets.md. Pure (no Firebase imports).

export const USER_SNIPPET_FIELDS = ['first_name', 'last_name', 'thumbnail'];

// What anonymous posts store instead of the author's details. The released
// 3.0.1 app fails a whole prayer request / testimony list when a post has no
// user_snippet (or no first_name / last_name in it), so a placeholder is kept
// rather than removing the field. It shows "Anonymous" for these posts anyway.
export const ANONYMOUS_SNIPPET = Object.freeze({ first_name: 'Anonymous', last_name: '', thumbnail: null });

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// The snippet for a users/{uid} document (or a stored snippet), normalised:
// trimmed names ('' when missing) and a non-empty thumbnail or null.
export const userSnippet = (user) => ({
    first_name: text(user?.first_name),
    last_name: text(user?.last_name),
    thumbnail: typeof user?.thumbnail === 'string' && user.thumbnail ? user.thumbnail : null,
});

export const snippetFullName = (snippet) => `${text(snippet?.first_name)} ${text(snippet?.last_name)}`.trim();

const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Whether a stored value is exactly `snippet` (a missing or malformed value
// never is, so it gets rewritten).
export const sameSnippet = (stored, snippet) => isMap(stored) &&
    USER_SNIPPET_FIELDS.every((field) => (stored[field] ?? null) === snippet[field]) &&
    Object.keys(stored).every((key) => USER_SNIPPET_FIELDS.includes(key));

// Whether a users/{uid} write changes what the snippets show. Writes that
// only touch other fields (last_active, search_tokens, ...) don't.
export const userSnippetChanged = (before, after) => {
    const a = userSnippet(before);
    const b = userSnippet(after);
    return USER_SNIPPET_FIELDS.some((field) => a[field] !== b[field]);
};

// Every place a user's snippet is copied to, found by the owner's id. Forum
// documents also carry the legacy flat author_name / author_image_url, which
// the released 3.0.1 app reads; they are kept in step until it is retired.
// Challenge groups keep snippets inside uid-keyed maps and have their own
// sync (challengeGroups/syncChallengeGroupSnippets.js).
export const SNIPPET_TARGETS = [
    { name: 'prayer_requests', collection: 'prayer_requests', ownerField: 'user_id', anonymous: true },
    { name: 'testimonies', collection: 'testimonies', ownerField: 'user_id', anonymous: true },
    { name: 'bug_reports', collection: 'bug_reports', ownerField: 'user_id' },
    { name: 'threads', collectionGroup: 'threads', ownerField: 'author_id', legacyAuthorFields: true },
    { name: 'comments', collectionGroup: 'comments', ownerField: 'author_id', legacyAuthorFields: true },
];

// The fields to write on one target document so it shows `snippet`, or null
// when it is already up to date. Anonymous posts get ANONYMOUS_SNIPPET.
// `imageUrl` is the download URL for author_image_url (null: no photo;
// undefined: unknown, so the stored value is left alone).
export const snippetUpdate = (target, data, snippet, imageUrl) => {
    const anonymous = target.anonymous && data?.is_anonymous === true;
    const wanted = anonymous ? ANONYMOUS_SNIPPET : snippet;
    const update = {};
    if (!sameSnippet(data?.user_snippet, wanted)) update.user_snippet = { ...wanted };
    if (target.legacyAuthorFields) {
        const name = snippetFullName(snippet);
        if (data?.author_name !== name) update.author_name = name;
        if (imageUrl !== undefined && (data?.author_image_url ?? null) !== imageUrl) update.author_image_url = imageUrl;
    }
    return Object.keys(update).length ? update : null;
};

// gs://bucket/path -> { bucket, path }, or null.
export const parseGsUrl = (location) => {
    const match = typeof location === 'string' ? /^gs:\/\/([^/]+)\/(.+)$/.exec(location) : null;
    return match ? { bucket: match[1], path: match[2] } : null;
};

// The Firebase download URL clients use (what getDownloadURL() returns).
export const firebaseDownloadUrl = (bucket, path, token) =>
    `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
