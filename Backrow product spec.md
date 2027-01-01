# Backrow: product spec

Dec 24, 2026 · @Khushmeet Singh

## What it is

Backrow is a private room where one group of friends watches Netflix and YouTube together and talks while it plays. The room, the call and the movie controls are one thing.

It replaces a setup that was tried and was awkward: Teleparty for sync, plus a WhatsApp call for talking. Two apps meant two volumes, two things to start, and no connection between the talking and the movie.

**It works if** friends open the room without being chased, and nobody reaches for another app during a movie.

Everyone streams in their own browser, from their own accounts. Backrow shares only the title, the position, and play or pause. It never copies or re-streams video.

## A movie night

1. Everyone opens the same bookmarked link. It never changes.
2. The front door shows who’s here and what’s on. They press **Come in**. The microphone connects and they can already hear each other.
3. Someone pastes a Netflix or YouTube link, or clicks the Backrow button on the video’s page.
4. It opens for everyone in the room, in a tab of its own.
5. Anyone presses play, and it starts for everyone who is watching. One person is enough.
6. Faces sit in small bubbles over the movie. The movie gets quieter while a friend speaks.
7. Anyone pauses. The faces grow so people can chat, and shrink again when the movie resumes.
8. Someone arrives late, presses **Come in**, and the movie opens at the current moment.

Setup happens once per person: install the extension, then allow it on Netflix, YouTube and the room’s address.

## Rules

### The room

- One room per group, at one secret link on backrow.party. There are no accounts; a friend types a name once and the browser remembers it.
- There is no host. Anyone can put something on, play, pause or jump.
- Six people at most, because calls run directly between browsers.
- The room can have a name. Anyone in it can change it.
- The room remembers its name, what’s on, and where the group stopped in each title.

### Playback

| When | The room |
| --- | --- |
| A title is put on | Opens it paused for everyone in the room; anyone can press play, even alone |
| Someone comes in while something is on | Opens it for them |
| Someone closes the movie tab | Leaves them on the call; it opens again when a friend puts something on, or when they press Go to the movie |
| Someone is in the room but not watching | Never waits for them |
| A watcher buffers for more than 1.2 seconds, or gets an ad | Holds the movie and says who for, until they’re back or anyone presses Keep playing |
| Someone arrives late | Keeps playing; they land at the current moment |
| Someone plays, pauses or jumps in Netflix itself | Does the same for everyone |
| The next episode starts for one person | Moves everyone to it |
| A YouTube video ends | Stops for everyone; autoplay is ignored |
| Someone clicks another video on YouTube | Moves everyone to it |
| Someone leaves the movie | Keeps playing for the rest |
| The last watcher leaves | Remembers the place and stays paused until someone presses play |
| A player drifts by more than 0.12 seconds | Speeds it up or slows it down by 5–10% |
| A player drifts by more than 1.5 seconds | Jumps it to the right spot |

### Talking

- Coming in connects the microphone. The camera is optional and off by default. Turning it off removes that person’s bubble from the movie.
- The movie drops to 35% volume while a friend speaks, then returns gently. This can be turned off.
- Friends and the movie have separate volume sliders, on the room page and over the movie.
- **V** mutes and unmutes from the movie tab, and Shift+V turns the camera on or off. “You’re muted” stays on screen while the microphone is off.
- Faces sit in a column halfway down the right edge, clear of the site’s own controls. They fade after six quiet seconds, grow when the movie is paused, and can be hidden. Small buttons show under them when the mouse moves; one opens the volumes.
- Headphones are recommended. On speakers, the microphone picks up the movie and sends it to everyone late.

## Chrome and Safari

Both browsers run the same code. Chrome is easy to share with friends; Safari needs Apple’s process before an install lasts longer than a day.

|  | Chrome | Safari |
| --- | --- | --- |
| Oldest version | 116 | 18, on a Mac |
| First test night | Load the unzipped folder in developer mode | Add the zip as a temporary extension |
| How long that lasts | Until removed | [24 hours, or until Safari quits](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension.md) |
| Lasting install | An unlisted Chrome Web Store listing | [TestFlight, through App Store Connect](https://developer.apple.com/documentation/safariservices/packaging-and-distributing-safari-web-extensions-with-app-store-connect) |
| Extra step | None | Choose **Always Allow** for Netflix, YouTube and the room |
| Tested so far | Yes, against stand-ins for Netflix and YouTube | Not yet run |

Faces are drawn inside the Netflix page. The alternative was a floating window, but Safari doesn’t support the feature it needs.

Phones, tablets, TVs and other browsers can join the call but can’t follow the movie.

## How it’s built

```text
+----------------------------------------+
| YOUR BROWSER                           |
|  +----------------------------------+  |          +----------------------+
|  | ROOM TAB                         |<----------->| BACKROW SERVER       |
|  | Your mic, camera and the call    |  |          | Knows who is here    |
|  | Hears who is speaking            |<======+     | and what is on       |
|  +----------------------------------+  |    :     +----------------------+
|                   ^                    |    :                 ^
|                   v                    |    :                 |
|  +----------------------------------+  |    :                 |
|  | EXTENSION                        |  |    :                 |
|  | Connects the two tabs            |  |    :                 |
|  | Same code for Chrome and Safari  |  |    :                 |
|  +----------------------------------+  |    :                 |
|                   ^                    |    :                 |
|                   v                    |    :                 v
|  +----------------------------------+  |    :     +----------------------+
|  | MOVIE TAB (Netflix or YouTube)   |  |    :     | FRIEND'S BROWSER     |
|  | Kept in step with the room       |  |    +====>| The same three parts |
|  | Faces and controls on top        |  |          | as yours             |
|  +----------------------------------+  |          +----------------------+
|                   ^                    |                      ^
+-------------------|--------------------+                      |
                    |                                           |
                    |                                           |
+--------------------------------------------------------------------------+
| NETFLIX OR YOUTUBE sends the video to each person separately             |
+--------------------------------------------------------------------------+

<--->  room updates: who is here, what is on, play, pause
<===>  voice and faces, straight between friends (: is the same line)
```

The server is one Go program with no database. A small file keeps the room’s key and name, what’s on, and the group’s place in each title. The page uses bevel.css and plain JavaScript.

**Privacy**

- Voice and faces go directly between friends’ browsers, encrypted. The server never receives them.
- A title’s artwork comes through the server, so Netflix and YouTube don’t learn who is at the door.
- The room link is the key. Anyone who has it can come in, so it’s never passed on to other sites.
- The extension can reach only netflix.com, youtube.com and the room’s address, and it acts only in the movie tab the room uses.
- Some networks block direct calls. An optional relay carries the encrypted call for them; [Cloudflare’s is free for the first 1,000 GB a month](https://developers.cloudflare.com/realtime/sfu/platform/pricing/).

## Scope

**Web first.** Backrow starts with Chrome and Safari on a computer. Other platforms, such as TVs and phones, come once that works.

**Version 1.0, built:** the permanent room, the call, Netflix and YouTube sync, the Backrow toolbar button, faces over the movie, the volume dip, and extension packages for Chrome and Safari.

**Next, in order:**

1. Fix whatever the first test night turns up.
2. Lasting installs: a Chrome Web Store listing and Safari through TestFlight.
3. A shelf of things to watch, and “Friday 9pm” plans with a reminder.
4. More streaming services, one at a time.
5. TVs and phones, once the web version works.

**Left out on purpose:** public rooms, friend requests, roles, recording, text chat, and copying or re-streaming video.

## First test night

Version 1.0 has met the real YouTube only in Chromium, and the real Netflix and Safari not at all. These checks need real accounts and a friend.

- [ ] Netflix and YouTube open, start and jump correctly in Chrome
- [ ] The same in Safari
- [ ] Faces stay visible with Netflix in full screen, in both browsers
- [ ] Faces reach the Netflix tab in Safari; if they can’t, initials show instead
- [ ] The volume dip feels natural, not distracting
- [ ] Echo on headphones, then on speakers
- [ ] Safari doesn’t lower the movie by itself while the microphone is on
- [ ] The next episode moves everyone
- [ ] The room waits correctly during an ad, if anyone has a plan with ads

## Risks

- **Netflix can change its player at any time.** Backrow steers it through an internal, undocumented interface. All of that code sits in one small file, so a break should be quick to find.
- **Ads are detected by guesswork.** If the room doesn’t wait for someone’s ad, the names it looks for need updating.
- **Store review could say no.** Chrome and Apple both review extensions, and this one controls another company’s site. Loading it by hand still works.

## Open questions

- Is the yearly Apple Developer Program fee worth it for the friends on Safari?
