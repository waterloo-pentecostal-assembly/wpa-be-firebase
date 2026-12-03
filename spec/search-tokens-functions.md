# Spec: Keep `search_tokens` up to date (wpa-be-firebase)

**Audience:** an autonomous coding agent working in the backend repo.
**Repo:** [`waterloo-pentecostal-assembly/wpa-be-firebase`](https://github.com/waterloo-pentecostal-assembly/wpa-be-firebase). All code lives in `functions-v2/`.
**Goal:** whenever a user's name or a challenge group's name/description changes, the backend writes a `search_tokens` array onto that document. It must use exactly the same algorithm as the mobile app, so the app's searches find the document. Also add a one-time backfill and the Firestore indexes the searches need.

---

## 0. Definition of done

1. Two Firestore triggers exist and are exported from `src/index.js`:
   - `updateUserSearchTokens` on `users/{uid}`
   - `updateGroupSearchTokens` on `challenge_groups/{groupId}`
2. A pure tokenizer, `searchTokens(text)` in `src/search.js`, produces **exactly** the tokens in the [test vectors](#4-test-vectors). Unit tests check this.
3. The triggers write only when the tokens actually change, so they never loop. Out-of-order events must never leave stale tokens behind.
4. A backfill script fills `search_tokens` on every existing `users` and `challenge_groups` document. It has a `--dry-run` mode and running it twice writes nothing the second time.
5. The three composite indexes in [§7](#7-firestore-indexes) are in the indexes file, and `firebase.json` points at the right file.
6. `npm run lint` and `npm test` pass in `functions-v2/`.

## 1. Background: how the app searches

Firestore can't do case-insensitive or substring queries, so every search in the app uses precomputed prefix tokens:

- **People search** (invite people to a challenge group) queries `users` with `is_verified == true` and `search_tokens array-contains <word>`.
- **Find a group** queries `challenge_groups` with `is_public == true` and `search_tokens array-contains <word>`. Browsing without a query uses `is_public == true` and `orderBy created_at desc`.
- The app splits the query into words using the same rules as the tokenizer. It ignores one-letter words and cuts longer words to 15 characters. It filters on the **longest** word, fetches at most 50 documents, and keeps those whose `search_tokens` contain **all** of the query words. So `"jones mar"` finds "Mary Ann Smith-Jones".
- **The app never writes `search_tokens`.** The Firestore rules stop clients from creating or changing the field, and the Admin SDK bypasses the rules. A document without `search_tokens` simply doesn't show up in search.

The app's tokenizer is the source of truth: `lib/domain/common/search.dart` in the app repo. It is reproduced exactly in §3.

## 2. Scope

**In scope**
- the tokenizer
- the two triggers
- the backfill script
- tests
- the composite indexes, plus the `firebase.json` indexes path

**Out of scope (do not do these)**
- `nudgeChallengeGroupMember` and any other challenge-group callable or notification
- Firestore security rules (deployed separately)
- Any change to the mobile app
- Changing how other triggers work, except the optional item in [§8](#8-optional-stop-the-user-snippet-trigger-from-running-on-every-user-write)

## 3. Tokenizer contract

### Searchable text per collection

| Collection | Text that gets tokenized |
|---|---|
| `users/{uid}` | `` `${first_name} ${last_name}` `` |
| `challenge_groups/{groupId}` | `` `${name} ${description}` `` (`description` is optional) |

A field that is missing, `null` or not a string counts as `''`.

### Algorithm

1. Lower-case the whole text with `String.prototype.toLowerCase()`. Do **not** use `toLocaleLowerCase`.
2. Split it into words on runs of characters that are neither Unicode letters nor Unicode digits: `/[^\p{L}\p{N}]+/u`. Drop empty strings. This means hyphens, apostrophes, punctuation and whitespace all separate words: `Smith-Jones` → `smith`, `jones`; `O'Brien` → `o`, `brien`.
3. For each word, add every prefix whose length is from **2** to **min(word length, 15)**. One-letter words add nothing, and words longer than 15 characters only get prefixes up to 15.
4. Remove duplicates, then sort ascending with the **default** JS sort (`[...set].sort()`, which compares UTF-16 code units). Do **not** use `localeCompare`.

### Reference implementation

This code was checked against the vectors in §4 on Node 24 (12/12 match):

```js
// src/search.js
// Must stay identical to the app's searchTokens() in
// lib/domain/common/search.dart (wpa-be-app).

export const SEARCH_TOKENS_FIELD = 'search_tokens';
const MIN_TOKEN_LENGTH = 2;
const MAX_TOKEN_LENGTH = 15;
const NON_WORD_CHARS = /[^\p{L}\p{N}]+/u;

const asText = (value) => (typeof value === 'string' ? value : '');

export const searchTokens = (text) => {
    const tokens = new Set();
    const words = asText(text).toLowerCase().split(NON_WORD_CHARS);
    for (const word of words) {
        const max = Math.min(word.length, MAX_TOKEN_LENGTH);
        for (let n = MIN_TOKEN_LENGTH; n <= max; n++) {
            tokens.add(word.slice(0, n));
        }
    }
    return [...tokens].sort();
};

export const userSearchText = (data = {}) =>
    `${asText(data.first_name)} ${asText(data.last_name)}`;

export const groupSearchText = (data = {}) =>
    `${asText(data.name)} ${asText(data.description)}`;

export const sameTokens = (a, b) =>
    Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((t, i) => t === b[i]);
```

### Parity pitfalls (don't "improve" these)

- **No Unicode normalization.** Don't add `normalize('NFC')`, don't strip accents, and don't trim. The app doesn't, and the query side must produce the same strings. Accented letters stay as they are: `Élan` → `él`, `éla`, `élan`.
- **Lengths and slicing are in UTF-16 code units** (`.length`, `.slice`), the same as Dart's `String`. Don't use `Array.from(word)` or `Intl.Segmenter`.
- Empty or whitespace-only text gives `[]`. Write `[]`; don't delete the field.
- Keep the constants 2 and 15 exactly as they are. If either one changes, the app must change in the same release.

## 4. Test vectors

These were generated by running the app's Dart `searchTokens()`. Save them as `functions-v2/test/fixtures/search_tokens_vectors.json`, and have the tests assert `searchTokens(input)` deep-equals `tokens` for every entry:

```json
[
  {"input": "Night Owls", "tokens": ["ni", "nig", "nigh", "night", "ow", "owl", "owls"]},
  {"input": "Stephen  Gawne", "tokens": ["ga", "gaw", "gawn", "gawne", "st", "ste", "step", "steph", "stephe", "stephen"]},
  {"input": "Stephen  Gawne ", "tokens": ["ga", "gaw", "gawn", "gawne", "st", "ste", "step", "steph", "stephe", "stephen"]},
  {"input": "Mary Ann Smith-Jones", "tokens": ["an", "ann", "jo", "jon", "jone", "jones", "ma", "mar", "mary", "sm", "smi", "smit", "smith"]},
  {"input": "O'Brien", "tokens": ["br", "bri", "brie", "brien"]},
  {"input": "Late-night readers, 9pm! Readers", "tokens": ["9p", "9pm", "la", "lat", "late", "ni", "nig", "nigh", "night", "re", "rea", "read", "reade", "reader", "readers"]},
  {"input": "A wonderfullylongname", "tokens": ["wo", "won", "wond", "wonde", "wonder", "wonderf", "wonderfu", "wonderful", "wonderfull", "wonderfully", "wonderfullyl", "wonderfullylo", "wonderfullylon", "wonderfullylong"]},
  {"input": "Élan Ñu", "tokens": ["él", "éla", "élan", "ñu"]},
  {"input": "ZOË Ångström", "tokens": ["zo", "zoë", "ån", "ång", "ångs", "ångst", "ångstr", "ångströ", "ångström"]},
  {"input": "", "tokens": []},
  {"input": "   ", "tokens": []},
  {"input": "Psalms at noon Lunch break readers", "tokens": ["at", "br", "bre", "brea", "break", "lu", "lun", "lunc", "lunch", "no", "noo", "noon", "ps", "psa", "psal", "psalm", "psalms", "re", "rea", "read", "reade", "reader", "readers"]}
]
```

Load the fixture with `fs.readFileSync(new URL('./fixtures/search_tokens_vectors.json', import.meta.url))` and `JSON.parse`. Don't use a JSON `import ... with { type: 'json' }`: the repo's ESLint 8 config (`ecmaVersion: 2022`) can't parse import attributes.

## 5. Implementation

### 5.1 Repo conventions to follow

- **Modules and runtime:** ESM (`"type": "module"`), Node 24, `firebase-functions` v2 API (`firebase-functions/v2/firestore`), `firebase-admin`.
- **Firestore handle:** import `firestore` from `src/firebase.js`. Importing that module initializes the Admin app from config, so **`src/search.js` must not import it**. Keeping the tokenizer free of side effects lets mocha test it without credentials.
- **Exports:** triggers live one per file under `src/updates/` and are re-exported from `src/updates/index.js` with `export * from './<file>.js';`. That index is already re-exported by `src/index.js`.
- **Tests:** mocha plus chai `expect` in `functions-v2/test/*.test.js`; see `test/utils.test.js` for the style.
- **Lint:** ESLint with the Google config, 4-space indent and single quotes (`functions-v2/.eslintrc.json`). Deploys run lint as a predeploy step, so the code must lint cleanly.

### 5.2 Files

| File | Contents |
|---|---|
| `functions-v2/src/search.js` | Tokenizer and helpers (§3) plus `tokensUpdate` (§5.3). Pure, no Firebase imports. |
| `functions-v2/src/updates/updateSearchTokens.js` | The two triggers. |
| `functions-v2/src/updates/index.js` | Add `export * from './updateSearchTokens.js';`. |
| `functions-v2/test/search.test.js` | Unit tests (§9). |
| `functions-v2/test/fixtures/search_tokens_vectors.json` | Vectors from §4. |
| `functions-v2/scripts/backfillSearchTokens.js` | Backfill (§6). |
| `firestore/firestore.indexes.json` and `firebase.json` | Indexes (§7). |

### 5.3 Decide whether to write

Put the decision in a pure function so it can be unit tested:

```js
// src/search.js
// Returns the tokens to write, or null when nothing needs writing.
export const tokensUpdate = (data, toText) => {
    if (!data) return null; // document deleted
    const tokens = searchTokens(toText(data));
    return sameTokens(tokens, data[SEARCH_TOKENS_FIELD]) ? null : tokens;
};
```

### 5.4 Triggers

```js
// src/updates/updateSearchTokens.js
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import {
    SEARCH_TOKENS_FIELD, groupSearchText, tokensUpdate, userSearchText,
} from '../search.js';

const NOT_FOUND = 5;
const FAILED_PRECONDITION = 9;

const syncTokens = async (event, toText) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const tokens = tokensUpdate(after.data(), toText);
    if (!tokens) return;
    try {
        // Only write if the document hasn't changed since this event.
        // Otherwise a newer event (which will compute the right tokens)
        // is on its way.
        await after.ref.update(
            { [SEARCH_TOKENS_FIELD]: tokens },
            { lastUpdateTime: after.updateTime },
        );
    } catch (error) {
        if (error.code === NOT_FOUND || error.code === FAILED_PRECONDITION) {
            return; // deleted or changed since; nothing to do
        }
        throw error;
    }
};

export const updateUserSearchTokens = onDocumentWritten(
    '/users/{uid}', (event) => syncTokens(event, userSearchText));

export const updateGroupSearchTokens = onDocumentWritten(
    '/challenge_groups/{groupId}', (event) => syncTokens(event, groupSearchText));
```

Required behaviour, and why:

- **`onDocumentWritten`**, not `onDocumentUpdated`. New groups are created by the app without tokens, and new users are created without them too, so creates must be handled as well.
- **Deletes do nothing.**
- **Compare before writing.** The trigger's own write fires it again, and the comparison ends that loop after a single no-op invocation. Most writes to these documents don't touch the searchable fields: members joining and leaving, invites, and `users.last_active` (written on every app open). Those must not cause a write either.
- **Use `update`, never `set`** (not even with `merge`). `update` writes only `search_tokens` and fails on a deleted document instead of recreating it.
- **Use the `lastUpdateTime` precondition.** Firestore triggers are at-least-once and can arrive out of order. Without the precondition, a rename A→B whose events are handled in the order B, A would leave A's tokens on the document. With it, the stale event's write is rejected and ignored. Confirm the Admin SDK version in `package.json` supports `update(data, precondition)`. It does in current `firebase-admin`; if it doesn't, the first argument can be a field path instead.
- **Only `search_tokens` is ever written.** Don't touch any other field.
- **Expect a short delay.** A newly created or renamed public group appears in the app's browse list immediately, but only in search once the trigger has run (a second or two). That is acceptable.

## 6. Backfill script

Add `functions-v2/scripts/backfillSearchTokens.js`. It runs once per environment, after the triggers are deployed.

- Import `firestore` from `../src/firebase.js` so it uses the repo's existing environment and config selection (`APP_ENV`, `GCLOUD_PROJECT`), and the tokenizer helpers from `../src/search.js`.
- Handle both collections: `users` with `userSearchText` and `challenge_groups` with `groupSearchText`.
- For each document, call `tokensUpdate(doc.data(), toText)` and write only when it returns tokens. Use `firestore.bulkWriter()` with `update`. Don't use a single batch: batches are capped at 500 writes.
- Flags:
  - `--dry-run` prints what would change and writes nothing.
  - `--collection=users|challenge_groups` optionally limits the run to one collection.
- Print a summary per collection: `scanned`, `updated`, `unchanged`, `failed`. Exit non-zero if anything failed.
- It must be idempotent: a second run reports `updated: 0`.
- Usage, which also goes in the README:
  ```sh
  cd functions-v2
  APP_ENV=dev node scripts/backfillSearchTokens.js --dry-run
  APP_ENV=dev node scripts/backfillSearchTokens.js
  ```
- Scale: under 2,000 verified users, so a simple `.get()` of each collection is fine. No pagination is needed.
- Each backfill write fires the triggers once, and they will see equal tokens and skip. On `users`, each write also fires the existing `updatePrayerRequestUserSnippet` trigger once; see §8.
- Running the backfill is a manual step; don't run it against dev or prod yourself. Test it against the emulator. The repo has a seed under `firestore/seed`, and the Firestore emulator is on port 8081.

## 7. Firestore indexes

The app's queries need these composite indexes. Merge them into the existing `indexes` array; keep every existing entry.

```json
{
  "collectionGroup": "users",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "is_verified", "order": "ASCENDING" },
    { "fieldPath": "search_tokens", "arrayConfig": "CONTAINS" }
  ]
},
{
  "collectionGroup": "challenge_groups",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "is_public", "order": "ASCENDING" },
    { "fieldPath": "created_at", "order": "DESCENDING" }
  ]
},
{
  "collectionGroup": "challenge_groups",
  "queryScope": "COLLECTION",
  "fields": [
    { "fieldPath": "is_public", "order": "ASCENDING" },
    { "fieldPath": "search_tokens", "arrayConfig": "CONTAINS" }
  ]
}
```

**Path mismatch to fix:** the indexes file is at `firestore/firestore.indexes.json`, but `firebase.json` has `"indexes": "firestore.indexes.json"`, which is a file at the repo root that doesn't exist. First confirm there's no root-level file. Then change it to `"indexes": "firestore/firestore.indexes.json"`, the same folder as `"rules": "firestore/firestore.rules"`, so `firebase deploy --only firestore:indexes` picks up the file.

## 8. Optional: stop the user-snippet trigger from running on every user write

`src/updates/updateUserSnippet.js` (`updatePrayerRequestUserSnippet`) runs on **every** `users` update. That includes `last_active` on every app open, and now `search_tokens` writes. Each time, it queries and rewrites all of that user's prayer requests.

- **Change (recommended):** return early unless `first_name`, `last_name` or `thumbnail` differ between `event.data.before` and `event.data.after`. Add a unit-testable helper and a test for it.
- **Report, don't fix, unless asked:** the existing code sets `userSnippet['thumbnail'] = newData['profile_photo']` inside `if (newData['thumbnail'])`. That looks like it should read `thumbnail`, and writing `undefined` into a Firestore update throws unless `ignoreUndefinedProperties` is enabled. Mention it in your summary so the owner can decide.

## 9. Tests (`functions-v2/test/search.test.js`)

- **Vectors:** every entry in the fixture matches `searchTokens(input)` exactly, including order.
- **Output shape:** sorted ascending, no duplicates, and every token is 2 to 15 characters long.
- **Bad input:** `searchTokens(undefined)`, `searchTokens(null)` and `searchTokens(42)` all return `[]`.
- **`userSearchText`:**
  - `{ first_name: 'Mary', last_name: 'Smith' }` → tokens include `ma`, `mary`, `sm`, `smith`
  - a missing `last_name` doesn't produce `undefined`/`null` tokens (for example, no `un` or `nu`)
- **`groupSearchText`:** includes words from `description`; a missing `description` is fine.
- **`sameTokens`:** equal arrays → true; different order, different length, or `undefined` → false.
- **`tokensUpdate`:**
  - `null` data → `null`
  - data whose `search_tokens` are already correct → `null`
  - missing or stale `search_tokens` → the new tokens
  - a change to an unrelated field (for example, `last_active` or `member_ids`) with correct tokens → `null`

Optional: test the triggers against the emulator (`firebase emulators:exec`). Create a group without tokens and expect tokens to appear. Rename it and expect them to be replaced. Update `member_ids` and expect no new write; check that `updateTime` is unchanged.

## 10. Acceptance checklist

- [ ] `npm run lint` and `npm test` pass in `functions-v2/`.
- [ ] All 12 vectors pass.
- [ ] In the emulator: creating `users/x` with `first_name: 'Mary', last_name: 'Smith-Jones'` gets `search_tokens` containing `mary`, `smith`, `jones`.
- [ ] Creating a `challenge_groups` doc with `name: 'Night Owls', description: 'Late-night readers'` gets tokens from both fields.
- [ ] Renaming a group replaces its tokens. Updating only `last_active` or membership fields writes nothing.
- [ ] Deleting a document doesn't recreate it.
- [ ] The backfill `--dry-run` writes nothing; a real run fills every document; a second run reports `updated: 0`.
- [ ] `firebase.json` points at `firestore/firestore.indexes.json`, and the file contains the three new indexes plus all existing ones.
- [ ] Nothing other than `search_tokens` (and, if done, the optional §8 early return) changed in behaviour.
- [ ] The summary lists the manual steps for the owner: deploy functions, deploy indexes, run the backfill per environment, and the §8 thumbnail observation.
