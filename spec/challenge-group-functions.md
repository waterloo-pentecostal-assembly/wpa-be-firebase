# Spec: Cloud Functions for challenge groups

> **Update (2026-12-01):** member and invite entries now hold the standard `user_snippet` map instead of flat `first_name` / `last_name` / `thumbnail`, and invites hold `invited_by_snippet` instead of `invited_by_name`. See wpa-be-app `docs/firestore/user_snippets.md`. The field names below describe the original design.

**Repo:** wpa-be-firebase (the Firebase backend for the WPA app).
**Client:** wpa-be-app (Flutter), which already ships the challenge groups feature. Where this spec says "the app", it means behaviour that is already built and must not break.

This spec covers five functions:

| # | Function | Kind | Purpose |
|---|---|---|---|
| 1 | `nudgeChallengeGroupMember` | HTTPS callable | A member nudges another member. **The app already calls this by name** |
| 2 | `notifyChallengeGroupInvitees` | Firestore trigger on `challenge_groups/{groupId}` | Notify people who were just invited to a group |
| 3 | `notifyChallengeGroupNewOwners` | Firestore trigger on `challenge_groups/{groupId}` | Notify members who were just made an owner |
| 4 | `syncChallengeGroupSnippets` | Firestore trigger on `users/{uid}` | Keep the copies of a user's name and photo inside groups up to date |
| 5 | `sendChallengeGroupSeriesReminders` | Firestore trigger on `bible_series/{seriesId}` | When a series' `is_active` goes from false to true, remind group members of their groups, and invite everyone else to join one |

Section 2 below also defines the notification settings and sending rules that functions 1, 2, 3 and 5 share. **Notifications are fire and forget:** nothing records what was sent (2.3).

---

## 0. Before you start

1. **Read the existing functions first and match them**: language, folder layout, Gen 1 vs Gen 2 API, region, lint, logging, error reporting and test setup. In particular, find and reuse:
   - the helper that returns a user's opted-in device tokens (`getOptedInDeviceTokens` or similar) and the code that sends FCM messages and removes dead tokens (the forum and prayer-request notifications use it);
   - the scheduled function that sends `dailyEngagementReminder`, for its **time zone** (function 5 uses it to compare dates);
   - any existing callable, for how it checks auth and App Check.
2. **Region:** the app calls `FirebaseFunctions.instance` with no region, so the callable **must be in `us-central1`** (or whatever region the existing callables use, if the app configures one in `injection.dart`).
3. **Contract with the app.** Don't change any of these: the callable name, its input, its error codes, the `notificationType` strings the app already routes (`challengeGroupInvite`, `challengeGroupNudge`), or the Firestore fields the app reads.
4. **Firestore rules:** functions use the Admin SDK and bypass rules. The one new collection, `challenge_group_nudges` (the nudge rate limit), is server-only and needs no client access. Check that the rules deny it by default (no wildcard match that allows it).
5. Out of scope: `search_tokens` (`updateUserSearchTokens`, `updateGroupSearchTokens` and their backfill have their own spec). They also trigger on `users/{uid}` and `challenge_groups/{groupId}`, so section 8 lists how they must interact.

---

## 1. Data these functions use

### `challenge_groups/{groupId}`

The document id is the group's 6-character join code. A group has at most 20 people, counting pending invites. Members and invites are stored twice: as id arrays (for queries and rules) and as maps keyed by uid (snippets for display). **An entry in a map whose uid is not in the matching array is ignored by the app.**

| Field | Type | Notes |
|---|---|---|
| `name` | string | 1 to 40 characters, trimmed |
| `description` | string | Up to 200 characters, may be `''` or missing |
| `is_public` | bool | Missing means `false` |
| `created_by` | string | Creator's uid |
| `owner_ids` | string[] | Owners. **Missing on older groups**: the creator is then the only owner (see `effectiveOwnerIds` below) |
| `created_at` | timestamp | |
| `member_ids` | string[] | Members |
| `members` | map | `{<uid>: {first_name, last_name, thumbnail, joined_at}}`. `thumbnail` is a `gs://` path or `null` |
| `invited_ids` | string[] | People with a pending invite |
| `invites` | map | `{<uid>: {first_name, last_name, thumbnail, invited_by, invited_by_name, invited_at}}`. `invited_by` is the inviter's uid. `invited_by_name` is the inviter's full name |
| `search_tokens` | string[] | Written by another function. Don't touch it |

The app writes map entries using field paths (`members.<uid>`, `invites.<uid>`), always in a transaction. The last member leaving deletes the document. When the last owner leaves, they name a successor, who is added to `owner_ids` in the same write that removes them from `member_ids`, `members` and `owner_ids`.

Mirror the app's owner rule exactly:

```ts
// Same as the app's ownerIdsOf().
function effectiveOwnerIds(data): string[] {
  if (Array.isArray(data.owner_ids)) return data.owner_ids;
  return data.created_by ? [data.created_by] : [];
}
```

### `users/{uid}`

Fields used: `first_name`, `last_name` (strings, trim before use), `thumbnail` (`gs://` path, `null` or missing), `is_verified` (bool, missing means `false`). Only verified users use the app.

- **Devices:** `users/{uid}/devices/{token}` holds `{token, platform, created_at}`. The document id is the FCM token.
- **Notification settings:** `users/{uid}/notification_settings/{autoId}` is a single document of boolean flags, for example `daily_engagement_reminder`, `prayers`, `new_forum_thread`.

### `bible_series/{seriesId}`

Fields used: `title`, `start_date` (timestamp), `is_active` (bool), `is_visible` (bool, missing means `false`).

**The current series** is defined exactly as the app defines it: the newest series by `start_date` where `is_visible == true`. It counts as running only if its `is_active` is `true`. The app runs `where('is_visible', '==', true).orderBy('start_date', 'desc').limit(1)`, so that index already exists.

```ts
async function currentActiveSeries(): Promise<{id, title, startDate} | null>
```

### `achievements/{uid}.series_progress`

Not used by these functions. It is listed only so you know the app reads it for the group screen.

---

## 2. Shared building blocks

### 2.1 Notification settings (new fields)

Add three boolean flags to the notification settings document:

| Field | Covers |
|---|---|
| `challenge_group_nudges` | Nudges (function 1) |
| `challenge_group_updates` | Invites (function 2) and being made an owner (function 3) |
| `challenge_group_reminders` | New-series reminders and join prompts (function 5) |

**A missing field means opted in.** This differs from the existing flags, which the token helper treats as opted out when missing. No existing user has these fields, and the app has no toggles for them yet, so treating missing as opted out would silently send nothing. Only an explicit `false` opts a user out. Extend the token helper with an option such as `{defaultWhenMissing: true}` rather than duplicating it. A user with **no** settings document follows the existing helper's behaviour.

The app will add the three toggles and write them as `true` at registration. That is a separate app change (section 9).

### 2.2 Sending

Every push is sent per user through the existing send helper, to that user's opted-in tokens, and removes dead tokens the way the existing code does.

- **Payload:** a `notification` block with `title` and `body`, plus `data`. The app's in-app banner reads `notification.title` and `notification.body`, and routes taps by `data.notificationType`.
- **All `data` values must be strings.**
- **Nudges** also set a per-group collapse key, so several nudges for the same group replace each other instead of stacking: Android `notification.tag` and APNs header `apns-collapse-id`, both `nudge_<groupId>`.
- **Names in copy:**
  - `firstName(u)` is `first_name.trim()`.
  - `fullName(u)` is `` `${first} ${last}`.trim() ``.
  - When a name is empty, use the fallback the copy table gives (usually "Someone").
- **Never reveal a recipient's settings to the sender.** Sending to a user with no tokens, or who opted out, is a silent success.
- Users who are not verified receive nothing from these functions.

### 2.3 Fire and forget

**Don't write a log, audit or duplicate-check record of any notification to Firestore.** The notification audit will be standardised separately later. Writing to Cloud Logging through the function logger is fine.

- **Leave retries off** for the triggers (functions 2, 3 and 5). With nothing recording what was sent, a retry would send the same notifications again.
- **Accept the rare duplicate.** Firestore can occasionally deliver the same event twice, and a duplicate event sends twice.
- **Accept missed notifications after a crash.** A send that fails or crashes partway isn't retried, so whoever hadn't been sent to yet gets nothing.
- **Exception:** the nudge rate limit (`challenge_group_nudges`, section 3) is not a log. The app relies on it to return `resource-exhausted`, so keep it.

---

## 3. `nudgeChallengeGroupMember` (callable)

The app calls `httpsCallable('nudgeChallengeGroupMember').call({groupId, memberId})` and maps errors as follows. Keep these codes:

| Code | The app shows |
|---|---|
| `resource-exhausted` | "You nudged them recently. Try again later." |
| `not-found`, `permission-denied`, `failed-precondition` | "Unable to send nudge" |
| anything else | "Unable to send nudge", and the app reports the error to crash reporting |

**Steps:**

1. If there is no `request.auth`, throw `unauthenticated`. Enforce App Check only if the other callables do.
2. If `groupId` or `memberId` is not a non-empty string, throw `invalid-argument`.
3. If `memberId == caller`, throw `failed-precondition`.
4. Read `challenge_groups/{groupId}`. If it is missing, throw `not-found`.
5. If the caller is not in `member_ids`, throw `permission-denied`. If `memberId` is not in `member_ids`, throw `failed-precondition`.
6. **Rate limit, in a transaction** on `challenge_group_nudges/{callerId}_{memberId}`.
   - Fields: `{caller_id, member_id, group_id, last_nudged_at, expire_at}`.
   - If `last_nudged_at` is within **20 hours** (`NUDGE_COOLDOWN_HOURS = 20`), throw `resource-exhausted`. Otherwise set `last_nudged_at = now` and `expire_at = now + 2 days` (TTL).
   - The limit applies to each caller→member pair **across all groups**, so two people who share several groups still get one nudge a day. 20 hours, rather than 24, lets someone who nudges daily at roughly the same time do so.
   - The transaction makes two concurrent taps produce exactly one success and one `resource-exhausted`.
7. Send to `memberId` using setting `challenge_group_nudges`.
   - The caller's name comes from `users/{callerId}`, falling back to the caller's `members` snippet, then "Someone".
   - The series title comes from `currentActiveSeries()`.
8. If the send itself throws unexpectedly, as opposed to the member having no or dead tokens, restore the previous rate-limit value (or delete the document if there was none) and throw `internal`.
9. Return `{}`.

| | Copy |
|---|---|
| Title | `{callerFirstName} nudged you` |
| Body, a series is running | `Keep going with {seriesTitle}. {groupName} is cheering you on!` |
| Body, no series is running | `{groupName} is cheering you on!` |
| Data | `{notificationType: 'challengeGroupNudge', groupId}`. The app opens the group |

---

## 4. `notifyChallengeGroupInvitees` (trigger)

**Trigger:** document written, `challenge_groups/{groupId}`. Creates are included; if `after` doesn't exist, return.

1. Compute `newlyInvited = after.invited_ids − before.invited_ids`, where `before` is `[]` on create. Then remove any uid that is in `after.member_ids`.
2. If the list is empty, return.
3. For each uid, with up to 10 sends at a time, send using setting `challenge_group_updates`.
   - The inviter's name is `after.invites[uid].invited_by_name`, falling back to `fullName(users/{invited_by})`, then "Someone".
   - One write can invite several people. Each gets their own notification.

| | Copy |
|---|---|
| Title | `You're invited to {groupName}` |
| Body | `{inviterName} invited you to join their challenge group.` |
| Data | `{notificationType: 'challengeGroupInvite', groupId}`. The app opens the Community tab, which lists the invite with Accept and Decline |

If someone declines and is invited again later, they are notified again. That is intended.

---

## 5. `notifyChallengeGroupNewOwners` (trigger)

**Trigger:** document updated, `challenge_groups/{groupId}`. If the repo uses Gen 2, use `onDocumentUpdatedWithAuthContext` so the function can name who did it. Owners are only ever added by updates: creation makes the creator the owner, and that needs no notification.

1. Compute `beforeOwners = effectiveOwnerIds(before)`.
2. If `after.owner_ids` is not an array, return.
3. Compute `newOwners = after.owner_ids − beforeOwners`, keeping only uids in `after.member_ids`.
   - Older groups: the first write of `owner_ids` contains the creator plus the new owner. The creator is already in `beforeOwners` through `created_by`, so only the new owner is notified.
4. If the list is empty, return.
5. Pick the copy:
   - **Succession:** `departedOwners = (beforeOwners ∩ before.member_ids) − after.member_ids`. If this is non-empty, the last owner left and named this person. The leaver's name comes from `before.members[leaver]`.
   - **Made owner:** the auth context is a user who is in `after.member_ids` and isn't the new owner. Their name comes from `after.members[authId]`, falling back to `users/{authId}`.
   - **Otherwise** (no auth context, an admin, or the Admin SDK): use the generic copy.
6. Send using setting `challenge_group_updates`.

| Case | Title | Body |
|---|---|---|
| Succession | `You're now the owner of {groupName}` | `{leaverFullName} left the group and made you its owner.` |
| Made owner | `You're now an owner of {groupName}` | `{actorFirstName} made you an owner. You can edit the group, add owners and remove members.` |
| Generic | `You're now an owner of {groupName}` | `You can now edit the group, add owners and remove members.` |

Data: `{notificationType: 'challengeGroupOwnerAdded', groupId}`. **This is a new type. The app doesn't route it yet** (section 9).

---

## 6. `syncChallengeGroupSnippets` (trigger)

**Trigger:** document updated, `users/{uid}`.

The goal is to keep the copies of the user's `first_name`, `last_name` and `thumbnail` up to date in:

- `members.<uid>` of the groups they are in;
- `invites.<uid>` of the groups they are invited to;
- `invites.<x>.invited_by_name` for invites the user sent, in groups they are still a member of.

1. **Cheap filter:** if trimmed `first_name`, trimmed `last_name` and `thumbnail` (missing counts as `null`) are all unchanged between `before` and `after`, return. This also makes the function ignore its own and other functions' writes to the user document, such as `search_tokens` and `last_active`.
2. **Read the current `users/{uid}`, not `event.data.after`,** so retried or out-of-order events converge on the latest values. If it is missing, return.
3. Query `challenge_groups` where `member_ids array-contains uid`, and also where `invited_ids array-contains uid`. Merge the results by id. Both queries use automatic single-field indexes.
4. For each group, with up to 10 at a time, run a **transaction** that re-reads the group and builds an update containing only the fields whose stored value differs:
   - If uid is in `member_ids` and `members[uid]` exists, update `members.<uid>.first_name`, `.last_name` and `.thumbnail`. **Never touch `joined_at`.**
   - If uid is in `invited_ids` and `invites[uid]` exists, update `invites.<uid>.first_name`, `.last_name` and `.thumbnail`.
   - For each `x` in `invited_ids` where `invites[x].invited_by == uid`, update `invites.<x>.invited_by_name` to `fullName(user)`.
   - Use field-path updates only, so the write never recreates a map entry for someone who has just left. If an entry is missing, skip it and log a warning.
   - If nothing differs, don't write. A no-op write would wake the group triggers for nothing.
5. Log how many groups were updated.

Write names trimmed, the same way the app writes invite snippets. If the inviter has already left the group, `invited_by_name` stays as it was. That is acceptable.

---

## 7. `sendChallengeGroupSeriesReminders` (trigger)

**Trigger:** document written, `bible_series/{seriesId}`. **It sends only when `is_active` goes from false to true.** A missing `is_active` counts as `false`, and so does a document that didn't exist before: a series created already active counts as activated. Every other write to a series returns straight away. That includes title edits, content changes, writes that leave `is_active` true, and deactivation.

Pushes go out as soon as an admin flips the flag. There is no delay or quiet-hours handling.

1. If `before.is_active` (missing counts as false) is true, or `after.is_active` isn't `true`, return.
2. **Only announce what the app will show as running.** Call `currentActiveSeries()`. If it returns nothing, or a series other than `seriesId`, log a warning and return. This covers a series that isn't visible, and an older series reactivated while a newer one exists. In both cases the app would not show it as the current series.
3. **Build the audience from the groups.** Read every `challenge_groups` document, ideally with `select('name', 'member_ids', 'invited_ids', 'invites')`, and build:
   - `groupsOf: uid → [{id, name}]` from `member_ids`, sorted by name;
   - `invitesOf: uid → [{groupId, groupName, inviterName, invitedAt}]` from `invited_ids`, newest first.
4. **Page through `users` where `is_verified == true`,** ordered by document id, 300 per page. Classify each user:
   - **In a group** (`groupsOf[uid]` is non-empty): send the group reminder.
   - **Not in a group, with a pending invite**: send an invite reminder for the newest invite.
   - **Neither**: send the join prompt.

   Send each page using setting `challenge_group_reminders`.
5. Write the counts to the function logger: `{members, invited, others, tokens, failures}`.

This follows 2.3: no Firestore record, and retries off. Set the timeout to the maximum allowed. If a run crashes or times out partway, users after that point get nothing.

**Turning a series off and on again sends the reminders again**, because nothing records that the series was already announced. Admins should know this.

**Copy.** Compare `start_date` with today as calendar dates, in the same time zone as the existing `dailyEngagementReminder` job:

| Start date | Title |
|---|---|
| Today | `{seriesTitle} starts today` |
| In the past | `{seriesTitle} has started` |
| In the future | `{seriesTitle} starts {weekday, month day}`, for example `John starts Monday, March 10` |

| Audience | Body | Data |
|---|---|---|
| In 1 group | `Read it with {group} and cheer each other on.` | `{notificationType: 'challengeGroupSeriesStarted', groupId}` |
| In 2 groups | `Read it with {group1} and {group2} and cheer each other on.` | `{notificationType: 'challengeGroupSeriesStarted'}` |
| In 3+ groups | `Read it with {group1} and {n} other groups and cheer each other on.` | `{notificationType: 'challengeGroupSeriesStarted'}` |
| Invited, not a member | `{inviterName} invited you to {groupName}. Join them to read it together.` | `{notificationType: 'challengeGroupInvite', groupId}` (the existing type: it opens Community, where the invite is) |
| Neither | `Read it with others. Join a challenge group, or start one and invite friends.` | `{notificationType: 'challengeGroupJoinPrompt'}` |

`group1` and `group2` are the user's groups in name order. `challengeGroupSeriesStarted` and `challengeGroupJoinPrompt` are **new types** (section 9).

---

## 8. How the functions interact

| Write | Also triggers | Required result |
|---|---|---|
| `syncChallengeGroupSnippets` updates a group | `notifyChallengeGroupInvitees`, `notifyChallengeGroupNewOwners`, `updateGroupSearchTokens` | All no-ops: `invited_ids`, `owner_ids`, `name` and `description` are unchanged |
| `updateUserSearchTokens` writes `users/{uid}.search_tokens` | `syncChallengeGroupSnippets` | No-op, because the step 1 filter sees no change |
| The app writes `users/{uid}.last_active` or a photo | `syncChallengeGroupSnippets` | Only a `thumbnail` change causes group writes |
| `updateGroupSearchTokens` writes a group | both group triggers | No-ops |
| An admin edits a series without turning `is_active` from false to true (title, content, deactivating, saving while already active) | `sendChallengeGroupSeriesReminders` | No-op |
| Writes to `challenge_group_nudges` | none | none |

Every trigger must decide from a before/after diff, never from the mere fact that a write happened.

### Notification types

| `notificationType` | `data` | Setting | Sent by | App routing today |
|---|---|---|---|---|
| `challengeGroupNudge` | `groupId` | `challenge_group_nudges` | 1 | Opens the group ✅ |
| `challengeGroupInvite` | `groupId` | `challenge_group_updates`, or `challenge_group_reminders` when sent by 5 | 2, 5 | Opens Community ✅ |
| `challengeGroupOwnerAdded` | `groupId` | `challenge_group_updates` | 3 | ❌ new: should open the group |
| `challengeGroupSeriesStarted` | optional `groupId` | `challenge_group_reminders` | 5 | ❌ new: the group if `groupId` is set, otherwise Community |
| `challengeGroupJoinPrompt` | none | `challenge_group_reminders` | 5 | ❌ new: Community |

The app ignores taps on types it doesn't know: the app just opens, and the foreground banner still shows. **The backend can ship before the app update.**

---

## 9. App changes (done separately in wpa-be-app, not by you)

- Route the three new types in `lib/app/router/deep_links.dart` (`locationForNotification`), and add tests.
- Add the three settings to `NotificationSetting`, `kNotificationSettingFields`, `defaultNotificationSettings()` (all `true`) and the Notification Settings screen.

---

## 10. Tests and acceptance criteria

Use the repo's existing test setup (the emulator suite and/or `firebase-functions-test`). Stub FCM and assert on the exact payloads.

**Unit tests for the pure helpers:** `effectiveOwnerIds`, the newly-invited diff, the new-owners diff and its case selection, the snippet diff, audience classification, copy formatting (1, 2 and 3+ groups; empty-name fallbacks), the `is_active` transition check (false→true, missing→true, created active, true→true, true→false), and the series title for a start date in the past, today and in the future, including across a time-zone day boundary.

**Integration tests, one per function:**

1. **Nudge**
   - The happy path sends the payload above.
   - Each validation failure returns its code.
   - A second nudge within 20 h returns `resource-exhausted`, and one after 20 h succeeds.
   - The same pair nudging from two different groups is rate-limited together.
   - Two concurrent calls give exactly one success.
   - A recipient who opted out (`challenge_group_nudges: false`) or has no tokens still gets success, and nothing is sent.
   - A send failure rolls back the rate limit.
2. **Invites**
   - Inviting two people sends two notifications.
   - Unrelated updates (rename, join, leave, snippet sync) send nothing.
   - An invitee with `challenge_group_updates: false` gets nothing; one with the field missing gets it.
3. **Owners**
   - "Make owner" on a group with `owner_ids` notifies only the new owner.
   - On an older group without `owner_ids`, the first write notifies the new owner and not the creator.
   - Succession uses the succession copy with the leaver's name.
   - Removing a member, a join, or a rename sends nothing.
4. **Snippet sync**
   - A name change updates `members.<uid>` and `invites.<uid>` in every affected group, and `invited_by_name` where the user is the inviter.
   - `joined_at` and every other field are unchanged.
   - A change to `last_active` or `search_tokens` writes nothing.
   - A user who left a group between the query and the transaction doesn't get an entry recreated.
   - Out-of-order events end with the latest name.
5. **Series reminders**
   - A user in one group, in two groups, invited only, and in neither each gets the right copy and data.
   - Unverified users and users opted out of `challenge_group_reminders` get nothing.
   - Turning `is_active` from false to true sends. Creating a series with `is_active: true` sends.
   - Other series writes send nothing: edits, saving while already active, deactivating.
   - Deactivating and then reactivating a series sends again. This is expected: nothing records that it was already announced.
   - Activating a series that isn't visible, or that isn't the newest visible series, sends nothing.

**Deliverables:**

- The five functions and their tests.
- The token-helper option from 2.1.
- The TTL policy for `challenge_group_nudges.expire_at`. Use a config file if the repo has one; otherwise add a deploy note.
- A short README section listing the new collection, the settings fields and the notification types.

---

## 11. Not in this spec (worth doing next)

- **Account deletion.** When a user is deleted, they remain in `member_ids`, `members`, `invited_ids`, `invites` and possibly `owner_ids`. A sole owner who is deleted leaves the group with no owner. The account-deletion flow should remove the user from their groups: promote the longest-standing member if they were the only owner, and delete the group if they were the only member.
- Notifying a member who was removed from a group.

## 12. Defaults chosen here (change them if you disagree)

| Decision | Default in this spec |
|---|---|
| New settings fields, and what a missing field means | Three fields; missing means opted in (2.1) |
| Nudge limit | Once every 20 h per caller→member pair, across groups |
| Who gets the join prompt | Every verified user not in a group, however long since they were last active (`last_active` could be used to skip dormant users) |
| Series reminder timing | Immediately when `is_active` goes from false to true (creating a series already active counts), only for the series the app shows as current, with no quiet hours. Reactivating a series sends again |
| Notification records | None in Firestore (fire and forget, retries off). Only the nudge rate limit is stored |
| `invited_by_name` | Kept up to date while the inviter is still a member |
