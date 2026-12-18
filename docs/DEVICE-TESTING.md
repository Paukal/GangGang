# Device testing checklist

Automated tests cover the API, permissions, realtime and push delivery (CI runs them on
every push). What they can't cover is real phones: installing the app, receiving pushes
with the screen off, and how it feels in the hand. Run through this once per phone type
after a release that touches the app shell, push or the service worker.

Use the production site: **https://gang.gangclub.workers.dev**

## Android (Chrome)

1. **Install**
   - [ ] Open the site in Chrome. Chrome's menu shows **Add to Home screen** or **Install app**.
   - [ ] The home-screen icon is the violet **GG** icon (round or rounded, depending on the phone).
   - [ ] Opening it from the home screen shows no browser address bar.
2. **Sign in**
   - [ ] **Continue with Google** works inside the installed app and returns to the app.
   - [ ] Closing and reopening the app keeps you signed in.
3. **Layout**
   - [ ] No page needs pinch-zooming to fit: Home, Availability, Events, an event, Chat, a channel, Profile, Members.
   - [ ] The Availability table scrolls sideways inside its card.
   - [ ] The bottom bar doesn't cover the chat message box or the last item on a page.
4. **Push**
   - [ ] Profile → Notification settings → **Turn on**, then allow notifications.
   - [ ] Ask someone to send a chat message, or post an announcement from another account.
         A notification arrives with the app closed and the screen locked.
   - [ ] Tapping it opens the right page (the channel or the event).
   - [ ] Muting a channel stops its pushes.
5. **Offline and updates**
   - [ ] With airplane mode on, the app still opens (it may show errors loading data).
   - [ ] After a new deploy, reopening the app shows **"A new version of GangGang is available"**,
         and **Reload** switches to it.

## iPhone / iPad (Safari, iOS 16.4 or newer)

Push on iOS only works for apps added to the Home Screen.

1. **Install**
   - [ ] Safari → **Share** → **Add to Home Screen**. The icon is the violet **GG** tile.
   - [ ] Opening it from the Home Screen shows no Safari bars, and the status bar area looks right.
2. **Sign in**
   - [ ] **Continue with Google** works from the installed app.
     iOS may open Google in a separate sheet and then return; check that you end up signed in.
   - [ ] Reopening the app keeps you signed in. iOS keeps Home Screen app data separate from Safari's.
3. **Layout:** same checks as Android, and also:
   - [ ] Tapping the chat box doesn't zoom the page in.
   - [ ] The keyboard doesn't hide the chat box.
4. **Push**
   - [ ] From the **Home Screen app** (not Safari): Profile → Notification settings → **Turn on**, then allow.
   - [ ] A message from someone else arrives as a notification with the app closed.
   - [ ] Tapping it opens the right page.
5. **Updates:** same as Android.

## Desktop (Chrome / Edge)

- [ ] The install icon in the address bar installs the app in its own window.
- [ ] Push notifications arrive while the window is closed and the browser is running.

## If something fails

Note the phone model, OS version and browser, what you tapped, and what you expected.
For push problems, also check **Profile → Notification settings**: it says whether this
device is subscribed or whether notifications are blocked in the browser settings.
