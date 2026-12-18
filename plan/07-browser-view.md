# Step 7: Browser view

**Goal:** see every task in a table in a browser, on the Mac or the phone. Telegram stays the only place to add or change tasks.

Asked for on 2026-12-18, after the six planned steps were deployed.

## What it shows

- Counts of overdue, due today, upcoming, unscheduled and closed tasks. Tapping a count filters the table to those tasks.
- A table with task, project, due date, reminder, priority, repeats and status, sortable by any column.
- Search over headings and descriptions, and filters for status, project and priority.
- Clicking a task shows its description and history.
- Up to 2,000 tasks, newest first. Sorting and filtering happen in the browser, to keep the Worker well inside 10 ms of CPU.

## Signing in

- `/dashboard` in Telegram sends a link that works once, within 10 minutes. The bot is already limited to your Telegram account, so only you can get a link.
- Opening the link shows an **Open my tasks** button. Only the button uses the link, so a link preview or a scanner can't use it up. Link previews are also turned off for every bot message.
- The browser then stays signed in for 30 days through an `HttpOnly`, `Secure`, `SameSite=Strict` cookie, or until **Sign out**.
- Only SHA-256 hashes of links and sessions are stored, in `web_tokens`. A link is used up in the same D1 batch that creates its session.

## How it is served

- The page, script and styles are public static files in `public/`, served free by Workers static assets. They contain no data.
- `/api/tasks` and `/api/tasks/<id>/events` return data only with a valid session, and are never cached.
- Task text is set with `textContent` only. A strict Content Security Policy allows scripts from the site itself and nothing else.
- Reads go through the core task module (`listAllTasks`, `getTaskEvents`). The browser view writes nothing to task tables.

## Done when

- [x] Without a session, the data routes return 401.
- [x] A link works once, and not after 10 minutes. A session ends after 30 days or on sign-out.
- [x] A repeated `/dashboard` update does not send a second link.
- [x] The page was checked in a browser with sample data, on a local server.
- [ ] The live page opens from a `/dashboard` link on the Mac and on the phone.
