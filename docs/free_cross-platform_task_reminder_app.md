---
title: "Free cross-platform task reminder app"
source: "https://claude.ai/chat/7a9077c2-3398-43e8-a113-8188b670afc7"
model: "claude-sonnet-5-5"
exported: 2026-12-16
---

# Human — Dec 16, 2026, 9:57 AM

Okay so, either we need to find an app or build one because I am now doing freelance, internship, job and personal project and I keep forgetting something per day, maybe a small task given to me that I'll do later 

I have notchnook pro and I add it there and I forget to mark it, and i have macbook + android phone so need cross-connectivity 

Another issue is, I do not want to pay for shit like todoist just for a todo/reminder 

Not to mention, we need another small feature, a goddamn meet recording, can't believe just to record a meet we have 10 shit and all are paid/pay subscription 

Can we build one for free or is there something existing by someone (surely) for free?

# Claude — Dec 16, 2026, 9:57 AM

Both exist for free, so don't build from scratch. Build only the glue.

**Todo/reminders (Mac + Android, free)**

- **Easiest:** Google Tasks + Google Calendar. Android has it built in, and Mac works through the browser or a PWA. It's boring, but the phone alarm actually nags you.
- **Nicer UI:** TickTick's free tier has reminders and cross-device sync. Some features are paywalled, but the basics aren't.
- **Open source:** Super Productivity or Vikunja, if you'd rather own the data.

Your real problem isn't the app. NotchNook is a capture tool, not a nagging tool. You add the task, nothing interrupts you, and you forget to close it. Whatever you pick needs push notifications on your phone and a fixed daily review. Otherwise you'll just have a new graveyard.

**If you want to build one, do a Telegram bot.** You message it "remind me to send the invoice at 6pm," and it stores the task and pings you at that time. Telegram already runs on Mac and Android with reliable push, so you skip building two apps. That's one evening of work with a free SQLite or Supabase DB. A bonus is a 9am "here's what's open" message every day, which fixes the forgetting problem.

**Meeting recording (free)**

- **OBS Studio:** records screen and system audio on recent macOS with no extra paid tool. Use it for any meeting platform.
- **Meetily:** open source, local recording plus transcription and summaries. Check that it's still actively maintained before relying on it.
- **Whisper (whisper.cpp or MacWhisper free tier):** free local transcription of any recording.

Since you're already working on a call-recording analyzer, the DIY version is easy. OBS records, a folder watcher runs Whisper, then Gemini or Claude produces a summary and action items. Those action items could go straight into the Telegram bot above, which ties the two problems together.

Tell people they're being recorded, because some countries and platforms require consent.

If you want, I'll start with the Telegram bot. Do you want it in Python or Node?

# Human — Dec 16, 2026, 9:59 AM

What's the deployment gonna look like? I will ofc need a backend for it no?

# Claude — Dec 16, 2026, 9:59 AM

Yes, but it's tiny: one small always-on piece that receives your messages and fires reminders on time. Your Mac can't be that piece, because it sleeps.

**Best free option: Cloudflare Workers + D1**

- Telegram sends each message to your Worker via a webhook, so nothing runs when you're idle.
- D1 (SQLite) stores the tasks.
- A cron trigger runs every minute, finds reminders that are due, and messages you.
- The 9am digest is just a second cron.
- The free tier is far beyond what one person needs, and there's no server to patch.

The catch is that this means Node/TS, so pick that over Python.

**Alternative: any always-on VPS**

If you already have a cheap VPS lying around, run a Python bot with long polling, SQLite, and a systemd service. It's dead simple and has no cron or webhook setup, but you're maintaining a server for a todo list. Oracle Cloud's always-free VM works if you don't have one, though signup can be annoying.

**What to avoid**

- Heroku/Render/Railway free tiers: they either sleep or have changed their terms repeatedly. Your reminder shows up 40 seconds late or never.
- Running it on your Mac: it dies the moment you close the lid, which is exactly when you'll forget things.

**Meeting recording** stays entirely local on the Mac (OBS + Whisper). Only the extracted action items get posted to the bot's endpoint, so the server never touches audio.

I'd go with Workers + D1 in TypeScript. Want me to lay out the project structure and write the bot?

# Human — Dec 16, 2026, 11:01 AM

Will that be sufficient for us? Can this free stack work, recording is a seperate thing and i always ask consent so that's not an issue, the question is, how do we do the backend?

# Claude — Dec 16, 2026, 11:01 AM

Yes, it's sufficient. For one person's reminders, the free tier is overkill. Rough numbers:

- **Cron every minute** is about 1,440 invocations a day. The free limit is 100,000 requests a day.
- **D1 free tier** gives you 5 GB of storage and millions of reads a day. A todo list won't get near that.
- **Telegram Bot API** is free with no message cost.

**How the backend works**

1. **Telegram → Worker (webhook).** You send "remind me to send the invoice tomorrow 6pm". The Worker parses it, saves a row `{id, text, due_at, done}` in D1, and replies "Saved".
2. **Cron → Worker (every minute).** It queries `WHERE due_at <= now AND notified = 0`, messages you each one with inline buttons (Done / Snooze 1h / Tomorrow), and marks it notified.
3. **Buttons → Worker.** Tapping Done updates the row. This is the part NotchNook never gave you: closing a task takes one tap on the notification.
4. **Daily digest cron (9am IST).** It lists everything open and overdue. Overdue items re-ping each day until you close them.
5. **Meeting action items:** a small authenticated `POST /task` endpoint on the same Worker. Your local Whisper script posts the extracted items there.

**Where the free stack can fail you**

- **Natural-language dates** ("tomorrow 6pm", "in 2 hours") are the hard part. Use a parser library like chrono-node, or call a cheap LLM to turn the text into an ISO time. The LLM route is more flexible, and the free Gemini tier is enough.
- **Authenticate the webhook.** Only accept your own Telegram user ID, or anyone who finds the bot can use it.
- **Time zone:** store UTC and convert with IST explicitly. This is the classic bug.
- **Cloudflare limits** can change, so check them when you deploy. I'm going from memory.

**What it won't give you:** a Mac-native UI. Telegram Desktop covers that. If you want it in NotchNook as well, the Worker can expose a `GET /tasks` endpoint, but treat that as phase two.

Build order: bot with add/list/done, then the reminder cron, then the digest, then the `/task` endpoint. Want me to write the Worker for steps 1 and 2?

# Human — Dec 16, 2026, 11:05 AM

Do you think we can make a custom widget for notchnook pro

# Claude — Dec 16, 2026, 11:05 AM

I found no sign that NotchNook, Pro or not, has a plugin or custom widget API. Its own pages only describe built-in widgets, so building one for it probably isn't possible. I couldn't check its docs directly, so check the settings and the site once before giving up on it.

You have three realistic options:

- **Use NotchNook as it is.** It can't show your Worker's tasks, but Telegram Desktop plus the 9am digest already covers the Mac side.
- **Build your own menu-bar app.** A small SwiftUI app that calls `GET /tasks` on the Worker and shows the open tasks with a Done button. You've already built a menu-bar app, so this is a weekend job. It's phase two, after the bot works.
- **Switch to an open-source notch app.** Atoll is an open-source, Swift/SwiftUI replica of NotchNook's feature set, so you can modify it and add a tasks module yourself. openNook plans a full plugin API for custom widgets, but that's only a plan and it's too new to rely on. Both are young projects, so expect rough edges.

Don't let the widget slow down the build. Your problem is forgetting, and a phone push notification with a Done button fixes that better than anything in the notch, which you'll stop looking at within a week. Build the bot first.

