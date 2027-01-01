# Backrow

A private room where one group of friends watches Netflix and YouTube together and talks while it plays. Everyone streams from their own account; Backrow shares only the title, the position, and play or pause. The [product spec](Backrow%20product%20spec.md) says what it does and why.

## Try it on your computer

Needs Go.

```sh
go run .
```

It prints the room's link. Open it in Chrome, come in, and follow the steps on the page to add the extension. Browsers allow the microphone on `localhost` and on `https` addresses only, so friends need the real thing below.

## Run it for friends

```sh
go build -o backrow .
BACKROW_URL=https://backrow.party BACKROW_DATA=/var/lib/backrow/room.json ./backrow
```

Put it behind something that serves HTTPS and passes WebSockets through.

| Setting | What it's for | Default |
| --- | --- | --- |
| `BACKROW_URL` | The address friends open. It's written into the extension, so set it before anyone downloads one | `http://localhost:8080` |
| `BACKROW_ADDR` | Where the server listens | `localhost:8080` |
| `BACKROW_DATA` | The file that keeps the room's key and name, what's on, and the group's places | `backrow.json` |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | A [Cloudflare TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/), for friends whose network blocks direct calls | none, calls are direct |

**The link is the key.** Anyone who has it can come in. The server prints it once when it starts and never logs it after that, but a proxy in front may log addresses, so turn that off. To change the link, stop the server, delete the `key` line from the data file, and start it again.

Restarting the server pauses the movie. Everyone reconnects by themselves, and the group's place is kept.

## Run it on Fly at backrow.party

`fly.toml` and the `Dockerfile` run one machine with the room's file on a volume. Only ever run one: the room lives in the server's memory.

First time, from the repository root:

```sh
fly launch --copy-config --no-deploy   # keeps fly.toml; pick another app name if "backrow" is taken
fly volumes create backrow_data --region sjc --size 1
fly deploy --ha=false
fly logs                               # the room's link is printed once, at start
fly certs add backrow.party
```

`fly certs add` prints the records to add in Cloudflare's DNS for backrow.party: an `A` and an `AAAA` named `@`. Set both to **DNS only** (grey cloud), so Fly can issue the certificate and no other proxy sees the room's link. `fly certs check backrow.party` says when it's issued.

Use `https://backrow.party`: the extension only talks to that address, so on `backrow.fly.dev` the call works but the movie won't stay in step. Download the extension again from the new room page, after removing one built for `localhost`.

## The extension

Each person downloads it from the room's page, with the room's address already in it. To write both packages to `dist/`, for a store listing or for Xcode:

```sh
BACKROW_URL=https://backrow.party ./backrow extension
```

The code is the same for Chrome and Safari; only the manifest differs.

## When Netflix or YouTube changes

Everything that depends on how they're built is in [`extension/player.js`](extension/player.js): finding the video, jumping on Netflix, and spotting ads.

## Where things are

| | |
| --- | --- |
| `room.go` | The rules: who holds the movie, what happens when someone leaves, moves or arrives late |
| `hub.go` | Connections, and passing the call's setup notes between friends |
| `media.go` | Reading links, and looking up a title's name and artwork |
| `store.go`, `relay.go`, `extension.go`, `main.go` | The file, the optional relay, the packages, the web server |
| `web/` | The room's page: `app.js` holds it together, `words.js` is how it puts things, `people.js` the bubbles, `call.js` the call, `voices.js` who's speaking, `faces.js` sends pictures to the movie tab |
| `extension/` | `background.js` connects the tabs, `movie.js` keeps the player in step, `overlay.js` draws over the movie |

## Tests

```sh
go test ./...             # the rules and the server
npm install && npm test   # whole browsers with the real extension; also needs ffmpeg and openssl
npm run check:youtube     # two browsers on the real youtube.com; fails if YouTube has changed under us
```

`npm test` runs against stand-ins for Netflix and YouTube (`test/standin.js`). They play through MediaSource like the real sites, but they can't tell you when a real site changes: `npm run check:youtube` does that for YouTube, and Netflix needs a person with an account.

GitHub runs the first two on every pull request to `main` ([`test.yml`](.github/workflows/test.yml)).
