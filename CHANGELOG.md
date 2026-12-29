# Changelog

What's new in GangGang, newest first. Versions follow `MAJOR.MINOR.PATCH`: patch for fixes,
minor for new features, major for big changes people must notice. New lines go under
**Unreleased**; `npm run release patch|minor|major` turns them into a version. The app's
"What's new" pop-up and the GitHub release show these lines, so write them for members.

## Unreleased

## 9.1.4 · 2026-12-29

- Fixed: maps (event check-in spots and shared locations) showed broken images instead of the map.

## 9.1.3 · 2026-12-29

- Profiles: "Most used" emojis now come before the titles.

## 9.1.2 · 2026-12-29

- Profile: no more "Change photo" button. Tap your photo to open it, then tap "Change photo" at the top. No photo yet? Tap the circle to add one.
- Other members' profiles: the photo's reactions and comments now come right under the name, before "Active …".

## 9.1.1 · 2026-12-29

- Club fund: the payment reference is now shorter, "GG" and today's date (e.g. "GG 2026-12-29").
- Profiles: the photo's reactions and comments sit right under the name.

## 9.1.0 · 2026-12-29

- Club fund (admins): a Members list with each person's starter's fee and how much they've paid in. The amount comes from confirmed payments, and admins can add a correction. It also shows who opened the payment link but hasn't paid yet, so you know whom to remind.
- Club fund: the fund rules are now on the fund page (tap "Show all" to read every rule). Admins can edit them in Fund settings.
- Profiles: titles, top emojis, photo likes and the Administrator label now use the full width under the photo, so there's no empty space below it.

## 9.0.0 · 2026-12-29

- Club fund: a "Pay with Swedbank" button. The admin makes a money request in the Swedbank app and pastes its link in Fund settings; members tap the button to open it in Swedbank and pay. The account details and QR code are still there for other banks.
- New: automatic check-in at events 📍. When creating or editing an event, tap "Add the spot on the map" and drag the map under the pin. While the event is on, opening GangGang near that spot (within about 150 m) checks you in by itself. People going get a reminder 10 minutes after the start to open the app. "I'm here" still works as before.
- Profiles: the profile photo now sits at the top, level with the name, instead of in the middle.
- Gamble surprises pay the person who posted the photo double: 2 points per bet of 1-5, 4 for 6-10, 6 for 11-15 and so on (won for every wrong guess, lost for every right one).
- Gamble surprises now spin a roulette wheel after you bet 🎡: the ball lands on the right answer's colour, then "You won" or "You lost" pops up before the photo opens. Tap to skip.

## 8.8.2 · 2026-12-29

- Gambles fixed: you win or lose exactly what you bet again. The tiers are for the person who posted the photo: they win or lose 1 point per bet of 1-5, 2 for 6-10, 3 for 11-15 and so on. Bets placed since the last update have been corrected.

## 8.8.1 · 2026-12-28

- Gamble surprises are wrapped again each time you open the chat, like other surprises. If you already bet on one, tapping it just opens the photo (you can't bet twice).

## 8.8.0 · 2026-12-28

- New: Split the bill on events (upcoming and past). Open an event, tap "Add expense", enter what it was for, how much and who paid, then pick who shares it, equally or in exact amounts. The card shows how much you owe or are owed, and the fewest payments to settle up. Tap "Paid" when someone pays back. People who owe get a notification with their share.
- Gambles: no more 20-point cap, so you can bet any amount up to the points you have. Winnings are tiered: a bet of 1-5 wins or loses 1 point, 6-10 wins or loses 2, 11-15 wins or loses 3, and so on.
- Gamble results are shared: once you've bet (or sent the photo), tap the 🎲 chip to see everyone's bets and how many points each won or lost. Before you open it, you only see how many people bet.

## 8.7.1 · 2026-12-28

- Your own Profile tab now shows your 3 most used emojis too.
- Gamble surprises are properly locked now: the photo doesn't appear in the chat's Media and can't be loaded at all until you bet. With 0 points you can still open one for free, but then you can't bet on it later.

## 8.7.0 · 2026-12-28

- New: gamble surprises 🎲. After picking a photo, tap "🎲 Gamble", write a question with a red and a black answer, and mark the right one. Others bet 1-20 points (never more than they have) before the photo opens: guess right and win your bet, guess wrong and lose it. You get +1 for every wrong guess and −1 for every right one. Tap "see bets" on your gamble to see who bet what.
- Admins can make any photo a gamble, and on a member's profile (with "Photos as surprises" on) can make every 1-5th photo of theirs a gamble with a question the admin writes. The member picks the right answer when sending, so the admin doesn't know it either.
- Profiles show each person's 3 most used emojis, from messages and reactions.
- New: titles 🏅. 32 fun badges like 🦉 Night Owl, 😂 Laugh Track, 🎲 High Roller or 👻 Ghost go to whoever leads over the last 30 days, and someone can take yours away. They show under the name on profiles (tap one to see why), and the Leaderboard lists them all, including the ones nobody holds yet and how to get them. Latest activity shows when someone takes a title. Updated every night.
- Editing someone else's message now costs 2 points instead of 5.
- Changing a nickname (yours or someone else's) now costs 2 points.
- The silent "phone connected" check-ins now run every 2 hours instead of every 30 minutes, so they flash up far less often.

## 8.6.0 · 2026-12-26

- New: disappearing surprises. After picking a photo, tap "👀 Disappearing surprise (3s)". It looks just like a surprise until it's opened, each person can open it once for 3 seconds, and it's deleted once everyone has seen it.
- New: send photos as surprises 🎁. Tap "🎁 Surprise" after picking a photo. It shows as a wrapped surprise until tapped, and wraps itself again when you come back to the chat. Long-press a photo you posted to wrap or unwrap it later (admins can do this for any photo). Admins can also turn on "Photos as surprises" on someone's profile so all their new channel photos arrive wrapped.
- You can now edit someone else's message from the last 24 hours, once a day (resets at midnight). It costs 5 points. Everyone else sees "edited by" with your name, but the person whose message you changed won't notice (admins see all edits).
- Fixed: turning push notifications off on a phone now stays off after you close the app.

## 8.5.0 · 2026-12-23

- New: Club fund (Profile → Club fund). See how much money is in the fund, who has paid this month, and every payment and expense. To pay, copy the account, amount and reference, or scan the payment QR code with your banking app, then tap "I've paid". An admin confirms it when the money arrives.
- New General messages pop out of the chat bubble for a few seconds, like in Messenger. Tap one to open the chat.
- Hiding the chat bubble no longer shows an Undo message: the small tab on the screen edge brings it back.

## 8.4.0 · 2026-12-22

- In a new or quiet chat, messages sit just above the message box, so you see your first message straight away, even with the keyboard open.
- The General chat bubble's red number now counts only General's unread messages.
- Messages at the bottom of the screen (like "Chat bubble hidden · Undo") can be swiped away, and the bubble's Undo goes away sooner.
- If your notifications arrive late (your phone holds them back while it's locked), GangGang tells you and shows the exact settings to change for your phone (Samsung, Xiaomi, other Android phones and iPhone), with a lock-screen test to check it worked. You can also open it any time: Notification settings → "Notifications arrive late?".
- Fixed: a chat message could send no notification at all if it arrived right after you'd read that chat (for example when you locked the phone straight after reading). Those notifications now wait a few seconds and are sent if the message is still unread.

## 8.3.0 · 2026-12-22

- Swipe left or right on Home, Availability, Events, Chat and Profile to move between them.
- The chat bubble now opens General on top of the page you're on. Back or the arrow closes it, and you're exactly where you left off: same scroll position, half-filled forms kept.
- Hiding the chat bubble shows Undo, and a small tab on the screen edge brings it back any time.

## 8.2.0 · 2026-12-22

- A General chat bubble floats at the bottom right on every screen except Chat, with your unread count. Tap it to jump into General. Drag it anywhere (it snaps to the nearest side), or drop it on the × to hide it until you next open the app.
- Event photos earn points: +5 for adding a photo of an event you were at, within 48 hours after it ends (once per event). The event page shows how long you have left.
- The morning after an event, the organizer and everyone who was there get a reminder to add photos.
- Fixed: chats you started typing in didn't show as "Draft:" in the chat list.

## 8.1.0 · 2026-12-22

- Admins can pick who organized an event, for example a past event someone else ran (Organizer, when adding or editing an event).
- Latest activity shows comments on and reactions to people's moods.
- Chats show a line like "Oskaras changed the chat wallpaper" when someone changes a chat's wallpaper or photo.
- Opening mood comments no longer pops up the keyboard straight away.
- Fixed: on the event form, the "Already happened" note overlapped the Ends field.

## 8.0.0 · 2026-12-22

- Online status works more like Messenger: you stay "Active now" for 5 minutes after leaving the app (a background tab on a computer keeps you online a bit longer).
- People whose phone got a notification in the last 15 minutes show in Around now (grey dot, "Phone"), even if they haven't opened the app. Their profile and your private chat with them show "phone connected 5 min ago". On Android the app also checks in silently about every 30 minutes, so this works on quiet days too (no sound, nothing in your notifications). Turn it off in Notification settings → Phone status.
- No more notifications about a chat you're looking at: reactions to your messages, replies and mentions there stay quiet while it's on screen.
- Organizer turns can last 1–6 days or 1–24 weeks (admin: Rotation → Turn length; applies from the next turn). A turn of several weeks needs one meet (+20, or −20 without one). In turns shorter than a week a meet is optional: +10 for organizing one, events count +5, and there's no penalty.
- Home and Rotation show the current turn's dates ("Organizer until Thu") and who's next.
- Meet now clears itself when a new organizer turn starts (marked "Clears each turn"). Its photos and files are deleted too.
- Admins can clear the Announcements chat (Clear chat, under its header).
- The Trips and activities chat is gone; trip events are now announced in General.
- Comment on someone's mood, and react to any mood (not only ones with a text). The mood's owner gets a notification.
- Tap Group mood on Home to see everyone's mood this week, react, or open its comments. Home shows the top 3.
- Tap an item in Latest activity to open where it happened: the photo (with its comments), the mood's comments, or the event.
- Chat wallpaper photo: anyone in a chat can set one for everyone (chat menu → Wallpaper photo).
- Drafts: a chat you started typing in shows "Draft:" with your text in the chat list, including private chats with no messages yet.
- The search at the top of Chat now finds people and chats. Tap a person to message them. Message search is still there ("Search messages instead", and in each chat's menu).
- Going back now returns you to where you were on the page instead of the top.
- Admins can add events that already happened (Events → Past → Add a past event), for the history and photos. They don't notify anyone.
- Fixed: tapping the small pictures under a message opened two pop-ups.

## 7.9.0 · 2026-12-22

- Dismissing an older alert leaves newer notifications unread.
- Added optional encrypted text messages with a key you share outside the app.
- Chat previews hide timed messages.
- Chat warns you if a timed message expires before delivery is confirmed.
- Drafts and queued messages stay with your account. Old drafts with no account are cleared.

## 7.8.0 · 2026-12-21

- Swiping a notification away on your phone (or tapping "Clear all") now marks it read in the app too. For a chat, that marks its mentions and reactions read, not the messages. Android only: iPhones don't tell the app.
- Reply from the notification: chat notifications now have 👍 and Reply. Reply opens the chat ready to answer that message.
- "New messages" line: a chat opens at the first message you haven't read, marked with a line.
- Voice messages: tap 1× to play at 1.5× or 2×. A dot shows voice messages you haven't played yet, and yours show "Played" once someone listens.
- Schedule a message: type it, then ＋ → Schedule message and pick a time (up to 30 days ahead). "N scheduled messages · View" above the message box lets you see or cancel them.
- Edit history: tap "edited" under a message to see what it said before.
- Seen by: tap the small pictures under a message to see who has seen it and when.
- Fixed: the reactions list on a message no longer scrolls sideways.
- Opening a chat now marks its notifications as read (mentions, replies, reactions, polls) and clears them from your phone.
- Chat notifications come first: they're sent before other notifications, and new ones sit at the top of your notifications list, one row per chat.
- Fewer phone notifications: everything from one chat shares one notification ("General · 12 new messages"), and when 3 or more chats are waiting they merge into one ("15 new messages in 3 chats"). On Android, tap the down arrow to see the latest messages.
- Opening Notifications marks everything as read (the "Mark all read" button is gone). What's new stays highlighted until you leave the page.
- Anyone can now volunteer to organize: tap "Volunteer to organize" on Home or in Rotation while the week has no meet yet. Members falling behind on points still get the Monday reminder as well.

## 7.7.0 · 2026-12-21

- Event photos: add photos to any event once it has started, from your gallery or the camera. Everyone sees them on the event, and event cards show how many there are (📷).
- New event type: tournament or competition.
- Hype meter: add one to your "I'm out" / "I'm free" story, just like the drunk-o-meter.
- Falling behind on points? You get a nudge on Monday, and Home shows "Volunteer to organize". The organizer gets your offer in a private chat and can approve or decline it there.
- Points card is more compact: the numbers sit next to the ring.
- On phones, the keyboard's Enter key now starts a new line in chat. Send with the send button.
- Availability: the comment is now "Comment / activity idea".

## 7.4.0 · 2026-12-21

- Can't organize this week? Tap "Can't organize" on Home (or in Rotation). The next person in the rotation is asked to take over, and you take their next turn. If they can't, the next one is asked. If nobody can, there's no penalty.
- No penalty when a meet wasn't possible: if on every day the organizer is free fewer than 3 others are free, a week without a meet isn't counted as failed, and the organizer keeps the turn for next week.
- Chat → Members: Call next to Message.
- Leaderboard: everyone ranked by points, with tabs for all time, this month and this week. Open it from Profile → Leaderboard, any Points card, or Home.
- Home shows this month's top 3 and your place.
- Points next to names in Members and Chat → Members.
- Streaks: 🔥 for 3+ events attended in a row, ⭐ for 2+ meets organized in a row.
- Points card: your rank ("#3 of 9") and History, which lists every change with its reason.
- You get a notification when you earn or lose points (+10 for Bowling, you're #2). You can turn it off in Notification settings → Points and leaderboard.
- Latest activity on Home shows "Tomas organized Bowling +20".
- Club emoji now show as pictures in notifications and in profile photo reactions and comments.

## 7.3.0 · 2026-12-21

- More room on screen: the top bar is gone. The logo and the notifications bell are now at the top of Home, and the Profile tab shows how many notifications you haven't read (Profile → Notifications).
- Club emoji now show as pictures in the chat list previews, not as :name: text.
- Call someone straight from their profile: tap Call next to Message, then choose voice or video.
- Links in messages can be tapped and open in a new tab.
- Points: everyone now has a score, shown as a ring chart on their profile. 10 points for each event you attend, 20 for each meet you organize, −20 when the organizer's week has no meet. Counting starts today.
- "I'm here": tap it on Home or on the event (from 1 hour before it starts until 1 hour after it ends) to get your attendance points.
- Organizers get a "Who came?" message the next morning to confirm the list. A meet counts as organized when at least 2 other people were there. If nobody confirms, the check-ins count after 48 hours.

## 7.2.0 · 2026-12-20

- Meet reminder the day before: a "Tomorrow" notification at 18:00 (with Going / Can't buttons), and a Today / Tomorrow card at the top of Home.
- Notifications buzz twice, short and quick (where the phone lets the app choose).
- Fixed: stories posted while the app was in the background didn't show until you restarted it.
- Availability calendar: in Availability, switch to Calendar to see the month, how many are free each day and your own answers. Tap a day to see who's free and set your answer for that day.

## 7.1.0 · 2026-12-20

- Home → Upcoming events: this week's meet shows first, with the pinned events below it.
- Self-destructing messages: in a chat, tap ＋ → Self-destructing message and pick 1 minute, 5 minutes, 1 hour or 24 hours. Messages you send then show a countdown and disappear for everyone when it runs out. Notifications don't show their text. Tap × above the message box to turn it off.

## 7.0.0 · 2026-12-20

- New "Your turn" card at the top of Home: everything waiting on you in one place (fill in your week, events to answer, polls to vote in, and your meet to create if you're the organizer), with buttons to do it right there.
- "Same as last week": one tap fills in your week like last week, on Home, in Availability, and as a button on the availability notification.
- Organizers: a new event starts on the best day from everyone's availability.
- Undo: deleting a message or a photo comment, removing a reaction, unpinning or ending your story now shows "Undo" for a few seconds instead of asking first.
- Search messages: in the Chat tab ("Search messages"), or in one chat from its ⋮ menu. Tap a result to jump to it.
- Pin messages: long-press a message → Pin. Up to 5 per chat; they show at the top, tap to jump to them.
- Notifications now stack per chat ("General · 4 new messages") instead of one per message.
- More notification buttons (Android): "I'm coming" / "Can't today" on "I'm out" notifications, and "Same as last week" on availability reminders.
- Share into GangGang from other apps (Android, installed app): Share → GangGang → pick a chat. Photos, videos and links land in the message box.
- Pull down at the top of a page to refresh it.
- Install help on Home: a one-tap Install button where the phone allows it, and the steps on iPhone.
- New members get a short welcome: add a photo and nickname, fill in your week, turn on notifications.
- Birthdays coming up in the next week show on Home.
- Events have a Calendar tab: a month view with dots on days with events.
- Bigger text: Profile → Appearance → Text size.
- Home: the stories row sits a little closer to "Upcoming events".

## 6.6.0 · 2026-12-20

- Swipe a message to the right to reply to it, like Messenger.
- Faster: the app downloads much less on first open (icons went from 465 KB to 22 KB), Home loads in fewer steps, and the other tabs are ready before you tap them.

## 6.5.0 · 2026-12-20

- Tapping someone's picture always opens their "I'm out / I'm free" story when they have one; tapping their name opens their profile. On a profile, tapping the photo asks: View story or View profile photo.
- In a story, tap the person's picture or name to go to their profile.
- Home now has the same "Around now" row as the Chat tab: who's out or free, who's online, and + to post your own.
- Top comments: react with any emoji, not only 👍. Tap the reaction button to pick one or to see who reacted. Earlier likes became 👍.
- Fixed: in the Reactions list, the emoji filters no longer get cut off at the left; they wrap onto a second line.
## 6.4.0 · 2026-12-20

- Drunk-o-meter 🍺: when you post "I'm out" or "I'm free", add a 0–100% meter. Everyone sees it in your story with a funny label and a random club emoji as the indicator. Slide it up or down in your story as the night goes on.
- Channel photos: give any channel a picture (⋮ → Add channel photo). It shows in the Chat tab and at the top of the chat; tap or long-press it to see it full screen.
- Reactions on a message now sit together in one pill. Tap it to see who reacted with what; to remove yours, tap your own name there.
- Tap someone's picture (in a chat or on their profile) and you see their "I'm out / I'm free" story first, like Instagram. Tap again for their profile or photo.
- Latest activity on Home now also shows reactions to profile photos ("Tomas reacted 😂 to Linas's photo").
- Chat tab: "Online now" is now "Around now". It shows who's out or free right now (tap to open their story) and who's online, and the + lets you post your own "I'm out / I'm free".
- @mentions are underlined: tap one to see who it is and open their profile. (Only names picked from the @ list become mentions and notify the person.)

## 6.3.0 · 2026-12-19

- New: "I'm out" / "I'm free". Already somewhere, or just got free? Tap + at the top of Home, say where or what, pick how long (1 h, 2 h, 4 h or tonight) and add a photo if you like. Everyone gets a notification, it's posted in the Meet chat, and your profile picture gets a coloured ring. Others open it full screen like a story and tap "I'm coming" (you're told) or "Can't today". Turn these notifications off in Notification settings → Spontaneous plans.
- Big emoji are bigger: holding the quick emoji inflates it twice as big as before, and big emoji in the chat show about twice their old size.
- The message bar is slimmer, with a small even gap above and below the message box.
- A club emoji as your quick emoji gets a round outline, so it's clear it's a button, and sits centred next to the message box.

## 6.2.0 · 2026-12-19

- Reply to a message: long-press it → Reply. Your message shows a quote of the original; tap the quote to jump to it. The person you replied to gets a notification, even if they muted the chat.
- Profile photo comments: like a comment (👍) and reply to it. Replies show under the comment, and its author gets a notification.
- The quick emoji and the message bar buttons now line up with the middle of the message box.

## 6.1.0 · 2026-12-19

- Your favourite reactions: the reaction row now shows the emoji you use most (club emoji too), pushing out defaults you don't use.
- In calls, tap ☺ to send emoji that float up on everyone's screen.
- Video calls now work with up to 8 people. The picture gets smaller as more people join, so calls stay smooth.
- New club emoji show up for everyone right away, without reopening the app.
- The reaction row after a long press now pops in more slowly, one emoji after another.
- Fixed: a club emoji as your quick emoji now shows as its picture, and holding it sends it big.

## 6.0.0 · 2026-12-19

- Voice and video calls! Tap 📞 or 🎥 at the top of any chat. A private chat rings the other person; a channel starts a group call others can join (video up to 4 people, voice up to 8). In a call: mute, camera on/off, switch camera, hang up. The chat notes "Missed call" or how long you talked.
- When the app is closed, an incoming call arrives as a notification: tap it to answer. Turn call notifications off in Notification settings → Calls and missed calls.

## 5.3.0 · 2026-12-19

- Fill in your availability for any future week: use the ▶ arrow on Availability, or tap "Same as this week" to copy your answers. Mood is asked once the week starts, and the Monday reminder skips you if you already answered.
- Club emoji from a photo: crop it first. Drag to move, pinch or use the slider to zoom.
- Chat: like Messenger, the newest message shows a faint ☺+ so you can react with one tap.

## 5.2.0 · 2026-12-19

- Share your location in chat: tap ＋ → Send my location, or share it live for 15 minutes or 1 hour. Live sharing moves your pin while GangGang is open on your phone, and you can stop it any time. Tap the map to open it in Maps.
- The message bar is tidier, like Messenger: ＋ (polls, club emoji and location), camera, gallery and microphone.
- Club emoji: make your own from a photo or an animated GIF (＋ → Club emoji → add). Use them in messages by tapping them or typing :name:, and as reactions (they're under "Club" when you tap + for more emoji). Up to 50 per club; whoever added one, or an admin, can remove it with a long-press.

## 5.1.0 · 2026-12-19

- Forward messages: long-press a message → Forward, then pick a channel or a person. Photos, videos and voice messages come along. Forwarding from a private chat into a channel warns you first, because the message will no longer disappear there.

## 5.0.0 · 2026-12-19

- Voice messages: tap 🎤 in the message bar, talk (up to 2 minutes), then send. Tap ▶ to listen; tap the waveform to jump ahead.
- New "Latest activity" on Home: see when someone changes their profile photo, comments on someone's photo or shares their mood.
- Long-pressing a message to react no longer selects the text or emoji like text.
- Camera videos: clearer sound, and you no longer hear yourself through the speaker while filming.

## 4.2.0 · 2026-12-19

- Short videos in chat: send clips of up to 5 seconds. Longer videos are cut to their first 5 seconds.
- Two buttons in the message bar: the gallery for photos and videos, and a camera. In the camera, tap for a photo or hold for a video.
- Videos play full screen with sound.
- Chat list: when you wrote the last message it now says "You: …" instead of your name.
- Private chats: reacting to your own message now shows "You reacted 😂 to your own message" (or "Reacted 😂 to their own message").
- New Media button in each chat's ⋮ menu: all photos and videos posted in that chat, newest first.

## 4.1.0 · 2026-12-19

- Away from the app for a day? At 18:00 you get one reminder of the messages you missed. Turn it off in Notification settings.
- Notifications now wait up to 3 days for a phone that's off or offline, instead of 1 day.
- Fixed: in Availability, the names in the Group table no longer slide over the top bar when you scroll.

## 4.0.0 · 2026-12-19

- The number on the app icon shows your unread chats and notifications.
- Quiet hours: no buzzing at night. Everything that arrives waits and comes as one "While you were asleep" summary. Set it in Notification settings.
- Buttons on notifications (Android): 👍 and Mark read on messages, Going and Can't go on events.
- Better reminders: "Are you coming?" 2 days before an event if you haven't answered, "Today" on the morning of, and a nudge before a poll you haven't voted in closes.
- Birthdays 🎂 and club anniversaries 🎉 are celebrated in General.
- Messages sent without a connection now wait and send themselves when you're back online.
- The app asks to turn on notifications until they're on, and keeps your phone subscribed.
