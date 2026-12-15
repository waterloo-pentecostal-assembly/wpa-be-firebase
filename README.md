# WPA BE Firebase 

This repository contains code for the following Firebase functionality:

* Firebase Functions and tests
* Firestore Rules and tests
* Firebase Emulator for local development 

All work on `wpa-be-app` should be done against the Firebase emulator. Any Firebase Functions and Firestore Rules should also be implemented against the emulator before deploying to the remote Firebase project. 

# Getting Started 

## Setup WSL2 on Windows

To simplify usage and development, follow [these instructions](https://docs.microsoft.com/en-us/windows/wsl/install-win10#manual-installation-steps) to setup WSL2 on your Windows machine using your choice of available Linux distros (recommended to use at least 18.04). 

## Installing Node 12 using NVM

1. Download the nvm install script via cURL: `curl -o- https://raw.githubusercontent.com/creationix/nvm/v0.33.0/install.sh | bash`
2. Ensure that nvm was installed correctly with `nvm --version`, which should return the version of nvm installed.
3. Install Node 12 by running `nvm install 12`.
4. Use Node 12 by running `nvm use 12`.

## Setting up the Repository

1. Clone repository.
2. `cd` into `wpa-be-firebase/function-v2`.
3. Ensure that you are using Node 12 by running `node -v`. 
3. Run `npm install`.

## Setting up Access

In order to run this application, you need to have appropriate access to the `wpa-be-app-dev` Firebase Project. Once this is configured, do the following. 

1. Go to Service accounts [settings page](https://console.firebase.google.com/project/wpa-be-app-dev/settings/serviceaccounts/adminsdk) for the `wpa-be-app-dev` project. 
2. Click `Generate new private key`.
3. Rename the downloaded JSON to `service-account-dev.json` and move it to `wpa-be-firebase/function-v2/src/config`.
4. Copy the `firebaseConfig` from [here](https://console.firebase.google.com/u/0/project/wpa-be-app-dev/settings/general/web:NGJmODYyMTctODE2Yy00ZmE4LTliODAtZDc3Zjg2ODAyYzY2) and put it in a new file `wpa-be-firebase/function-v2/src/config/client-config-dev.json`. Reformat to proper json. 

## Installing the Firebase CLI

1. Follow [these instructions](https://firebase.google.com/docs/cli#install_the_firebase_cli) to install the CLI application on your machine. 
2. Once completed, follow [these instructions](https://firebase.google.com/docs/cli#sign-in-test-cli) to log in and test the Firebase CLI. In the response of `firebase projects:list` you should see `wpa-be-app-dev`. If not, you will have to request access to this project.
3. Once you have access to `wpa-be-app-dev`, run `firebase use wpa-be-app-dev`.

## Running the Firebase Emulator

1. `cd` into `wpa-be-firebase/`.
2. Run `firebase emulators:start --import firestore/seed` to start the emulator using seed data. 
3. Go to `http://localhost:4000/` on your browser and verify that the emulator is running. 

## Running Tests

1. Ensure that the emulator is running. 
2. `cd` into `wpa-be-firebase/function-v2`.
3. Run `npm test`.

### Integration tests (emulator)

`npm run test:integration` (in `functions-v2`) starts the Firestore emulator, runs `test-integration/`, and stops it. FCM is stubbed, so nothing is sent. It needs `src/config/service-account-dev.json` (or `SERVICE_ACCOUNT_CREDENTIALS`), like local development.

## Challenge groups

Functions in `functions-v2/src/challengeGroups/` (spec: `spec/challenge-group-functions.md`):

| Function | Kind | What it does |
|---|---|---|
| `nudgeChallengeGroupMember` | HTTPS callable (`us-central1`) | A member nudges another member. Called by the app by name |
| `notifyChallengeGroupInvitees` | Firestore trigger, `challenge_groups/{groupId}` | Notifies people who were just invited |
| `notifyChallengeGroupNewOwners` | Firestore trigger, `challenge_groups/{groupId}` | Notifies members who were just made an owner |
| `syncChallengeGroupSnippets` | Firestore trigger, `users/{uid}` | Keeps the user's name/photo copies inside groups up to date |
| `sendChallengeGroupSeriesReminders` | Firestore trigger, `bible_series/{seriesId}` | When a series' `is_active` goes from false to true, reminds group members and invites everyone else to join a group |

**Collection:** `challenge_group_nudges/{callerId}_{memberId}` is the nudge rate limit (one nudge per caller→member pair every 20 hours, across groups). Server-only: the Firestore rules deny it to clients. Documents expire through a TTL policy on `expire_at`, defined in `firestore/firestore.indexes.json` and deployed with `firebase deploy --only firestore:indexes`.

**Notification settings** (in `users/{uid}/notification_settings/{id}`). Unlike the older flags, a **missing field means opted in**; only an explicit `false` opts out:

| Field | Covers |
|---|---|
| `challenge_group_nudges` | Nudges |
| `challenge_group_updates` | Invites, being made an owner |
| `challenge_group_reminders` | New-series reminders and join prompts |

**Notification types** (`data.notificationType`):

| Type | `data` | Sent by |
|---|---|---|
| `challengeGroupNudge` | `groupId` | nudge |
| `challengeGroupInvite` | `groupId` | invites, series reminders (pending invite) |
| `challengeGroupOwnerAdded` | `groupId` | new owners |
| `challengeGroupSeriesStarted` | `groupId` when the user is in exactly one group | series reminders |
| `challengeGroupJoinPrompt` | none | series reminders |

Notifications are fire and forget: nothing is recorded in Firestore and the triggers don't retry. Turning a series off and on again sends the reminders again.


## Daily engagement reminder

`dailyEngagementReminder` (`functions-v2/src/notifications/dailyEngagementReminder.js`, logic in `dailyReminderLogic.js`) runs every half hour. Each run:

1. Reads every opted-in user's reminder settings (one small doc each; users are in different time zones, so whose half hour it is can't be a query).
2. Keeps the users whose chosen time is the current half hour **in their own time zone**.
3. For each of them, finds the active series' day dated today in their zone (the same way the app picks today's day on the device). No day today: nothing is sent.
4. Skips users who have already done **today's** engagement: a completion that isn't a draft for any of today's contents (the rule the app and `updateProgress` use for a done day). Catching up on another day doesn't count.
5. Sends to everyone else's devices directly (`sendToUser`), not through the `daily_engagement_reminder` FCM topic. Devices are still subscribed to that topic, but nothing sends to it any more.

**Settings** (in `users/{uid}/notification_settings/{id}`):

| Field | Meaning |
|---|---|
| `daily_engagement_reminder` | On/off (bool), as before |
| `daily_engagement_reminder_time` | `"HH:mm"`, 24-hour local time, on the hour or half hour (`"07:00"`, `"19:30"`). Missing or invalid means `"10:00"` |
| `time_zone` | IANA zone of the user's device (`"America/Halifax"`). The app updates it when a session starts, when the app comes back to the foreground and the zone has changed, and when the time is saved. Missing or invalid means `America/Toronto` (`APP_TIME_ZONE`). Only `Area/City` names (and `UTC`/`GMT`) are accepted: Intl also accepts some abbreviations as legacy aliases with other meanings (`AST` is Alaska, `EST` Panama) |

Users on app builds from before reminder times have neither field, so they get the reminder at 10:00 Toronto time as before, now also skipped once they've engaged.

The job runs on the hour and half hour, so zones with a 45-minute offset (Nepal, Chatham Islands) get the reminder 15 minutes after their chosen time.

**Index** (in `firestore/firestore.indexes.json`): the collection-group single-field index on `notification_settings.daily_engagement_reminder`. Deploy the indexes before the function, or the runs fail with `FAILED_PRECONDITION`.

**Cost:** each run reads one settings doc per opted-in user (48 runs a day), plus one completions query per user who's due. Fine at the app's size; past a few thousand opted-in users, keep a list of the zones in use and query by zone and time instead.

## Deployment

There are two environments: `dev` (`wpa-be-app-dev`) and `prod` (`wpa-be-app`).

### Switching Environments

To switch to the **dev** environment:
```bash
firebase use wpa-be-app-dev
```

To switch to the **prod** environment:
```bash
firebase use wpa-be-app
```

### Deploying Functions

Make sure you are in the root directory (`/Users/jramsamooj/development/wpa/wpa-be-firebase`) before running these commands.

**Deploy all functions:**
```bash
firebase deploy --only functions
```

**Deploy a single function:**
To deploy only a specific function (e.g., `updateSeriesContentSnippetOnWrite`), allow for faster updates:
```bash
firebase deploy --only functions:updateSeriesContentSnippetOnWrite
```

The code automatically detects the environment and loads the appropriate configuration (`dev` or `prod`) based on the Firebase project currently in use.

**Note:** The `firebase.json` file in the root directory is configured to point to the `functions-v2` directory (`"source": "functions-v2"`). This ensures that running `firebase deploy` deploys the new v2 functions.

### Deploying Firestore Rules and Indexes

Rules live in `firestore/firestore.rules` and indexes (plus field overrides such as TTL policies) in `firestore/firestore.indexes.json`. Run these from `wpa-be-firebase/`, after testing the rules against the emulator.

1. Confirm which project is active (`firebase use`), or pass `--project <id>` to each command.
2. Check that the rules compile without deploying anything:
   ```bash
   firebase deploy --only firestore:rules --dry-run
   ```
3. Deploy:
   ```bash
   # Rules only
   firebase deploy --only firestore:rules

   # Indexes only
   firebase deploy --only firestore:indexes

   # Rules and indexes together
   firebase deploy --only firestore
   ```
4. To deploy to prod without switching the active project, add `--project wpa-be-app`, e.g. `firebase deploy --only firestore:rules --project wpa-be-app`.

**Notes:**

* Always pass `--only`. A bare `firebase deploy` also deploys every Cloud Function.
* Rules take effect within about a minute. New indexes take a few minutes to build; check their status in the Firebase console under **Firestore → Indexes**.
* When deploying indexes, the CLI offers to delete any live index that isn't in `firestore.indexes.json`. Answer **No** unless you mean to remove it, and don't pass `--force`, which deletes them without asking. If you create an index in the console, add it to `firestore.indexes.json` too. To see what is live, run `firebase firestore:indexes --project <id>`.
* The rules end with a catch-all deny, so a new collection used by the app needs its own `match` block before deploying.
