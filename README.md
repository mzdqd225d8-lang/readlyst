# Readlyst

Discover books through Hardcover, see what you already have in BookOrbit, and request what's missing through your own Prowlarr indexers. Ebooks and audiobooks.

## Install

You need Docker, a running BookOrbit, and somewhere to get books from: Prowlarr with an indexer and a download client, a source plugin, or magnet links you find yourself.

1. Download [docker-compose.yml](docker-compose.yml) and [.env.example](.env.example) into an empty folder. Rename the second one to `.env` and fill in the two folder paths.
2. Run `docker compose up -d`.
3. Open `http://your-server:8788` and create your login. The first time, it asks for a setup code that Readlyst prints to its log when it starts; run `docker compose logs readlyst` to read it. This keeps a stranger from claiming the login if the server is reachable before you finish setting it up.
4. Follow the setup steps. They connect Hardcover (a free account is needed), BookOrbit, Prowlarr and qBittorrent, then test every connection and folder. You can skip any step and finish it later in Settings.

Something not arriving? **Settings > Checks** runs the same tests again and says what to change.

| Service | What it needs |
| --- | --- |
| Hardcover | A token. The link in Settings opens Hardcover's form with the right permissions ticked. |
| BookOrbit | Its address and a key from **Settings > You > API keys**. Read access is enough, unless you use [Genres](#genres). |
| Prowlarr | Its address and the key from **Settings > General**. |
| qBittorrent or SABnzbd | Optional. Adds live progress and tells Readlyst exactly when a download is done. Magnet links and torrent plugins need qBittorrent. |

Use addresses the container can reach, such as `http://192.168.1.10:3000`. `localhost` means the Readlyst container itself.

## Update

In the folder with your `docker-compose.yml`:

```
docker compose pull; docker compose up -d
```

Your settings and books are in the `data` folder and stay as they are. **Settings > Updates** says when there is a new version. For that, Readlyst reads the newest version number from GitHub once a day. You can turn it off there.

To build it yourself instead, run `docker build -t ghcr.io/mzdqd225d8-lang/readlyst:latest .` in this folder, then `docker compose up -d`.

## Light mode and your iPhone's Home Screen

**Settings > Appearance** switches between light and dark, or follows the device. Each browser keeps its own choice.

To open Readlyst like an app on an iPhone, open it in Safari, tap **Share**, then **Add to Home Screen**, and leave **Open as Web App** on.

## Discover without a library

With no books on Hardcover or in BookOrbit, Discover shows what's popular, new and awaited, and lets you browse by genre. Pick a few books you've enjoyed for personal suggestions. As soon as either library has books, those are used instead.

## A book is in the Book Dock folder, but BookOrbit doesn't show it

1. In BookOrbit, open the Book Dock and press **Rescan**. If the book appears, BookOrbit isn't being told about new files. That is normal when the folder is on a network share (SMB or NFS). BookOrbit [doesn't support](https://github.com/bookorbit/bookorbit/blob/main/docs/STORAGE.md) a Book Dock on a share, so move it to a local disk. You can still share that local folder with your other computers.
2. Look as an administrator, or give your account permission to manage the dock. With access alone, BookOrbit only shows you files you uploaded yourself.
3. Set `PUID` and `PGID` in Readlyst's `.env` to the numbers BookOrbit uses.

`docker logs readlyst` has a line for each book it saves, with the owner and permissions it was given.

## Library

Each Hardcover shelf is a row, and **See all** opens it as a list. To find books you only have half of, set **Show** to **Ebook but no audiobook** or **Audiobook but no ebook**. Each book then has a button to request the other version.

## Series

**Series** lists every series with a book in BookOrbit, and those you've read to the end on Hardcover. It opens on all of them, with the file types you have under each cover. Books that are out and not in BookOrbit say **Missing**. Books that aren't out yet have a dashed outline and their date. You can request any or all of them. Book lists are checked daily, or when you press **Check for new books**.

**Follow** a series to have its new books requested for you, in the formats you choose, on the day they come out. Books that are already out when you press it aren't requested.

## Lists

**Lists** shows your own Hardcover lists and the ones you follow. Open one to see its books in order, with what you have in BookOrbit and a button to request the rest. It needs a Hardcover token that may read lists. If yours is from before version 0.13, the page links to Hardcover's form with the right permissions ticked.

## Requesting several books

**Request several** in the Library opens a shelf as a list to tick. With **Show** on **Ebook but no audiobook**, it lists only what's missing. Up to 400 books and formats go in one request.

## Your shelf and rating

Each book page shows your Hardcover shelf and rating, and changes both. This needs a Hardcover token that may change your library: the link in Settings asks for it. Readlyst never removes a book from Hardcover.

## Notifications

**Settings > Notifications** sends a message through [ntfy](https://ntfy.sh), a Discord webhook or a Telegram bot when a book is ready to import, a request needs you, a reminder is due, or a followed series has a new book. Messages contain book titles, so pick an ntfy topic nobody can guess.

## Matching BookOrbit to Hardcover

Readlyst uses the Hardcover ID stored in BookOrbit, then title and author, then ISBN. Every sync checks the links again: merged duplicates are followed to the entry that was kept, and a link to a near-empty entry moves to a fuller one of the same book. To set a link yourself, open the book and choose **Wrong match?**. That choice is never overridden. **In BookOrbit > No Hardcover match** in the Library lists the rest.

## Genres

**Library > Genres** tidies the genres in BookOrbit. It is off until you turn it on there. Readlyst looks up each book on Hardcover and Goodreads, then suggests genres from one consistent list, with tropes and content warnings as tags. Nothing is written until you press **Apply**, and every change can be undone.

To write changes, BookOrbit's key needs **Read and write** access and the **Edit metadata** permission. A key that only reads is enough to look at the suggestions. To change it, make a new key in BookOrbit and enter it in **Settings > Libraries**.

- Genres a book already has are never taken off. They are only respelled to match the list, so `Sci-Fi` becomes `Science Fiction`. Words that aren't genres, such as `Audiobook` or `Fiction`, are removed.
- Genres are added only to books that have none or needed tidying, until the book has three. `LGBTQ+` comes on top of that, and is suggested for any book whose genres, tags or sources say so, such as `MM Romance`. Settings can change the number or turn this off.
- Tags a book already has always stay. Genres and tags that are locked in BookOrbit don't change.
- **×** leaves a name out of that book for good.
- New books are looked up after each library sync. **Settings > Genres** can also apply suggestions without review.
- Goodreads is asked through BookOrbit, so it has to be turned on there under **Settings > Metadata > Providers**. It makes the first check slow, at 5 to 10 seconds a book.
- If BookOrbit is set to write metadata into your book files, these changes are written there too.

To use your own lists, copy `genres.json`, `tropes.json`, `warnings.json` or `junk.json` from [server/genre-lists](server/genre-lists) to `data/genres` and edit it. Each line is the name you want, then the spellings that should turn into it. Then choose **Look everything up again**.

If you ran the separate BookOrbit Genre Manager before, stop it first, so the two don't suggest different things for the same book. To keep its history, copy its `/data/state.json` to `data/genres/state.json` before you turn this on.

## Source plugins

**Settings > Source plugins** adds sites that Readlyst searches alongside Prowlarr. It runs the same single-file plugins (`index.mjs`) as BookOrbit, version 1 of its plugin contract. Install the file, check its settings, then turn it on. You can also copy a plugin's folder to `./data/plugins/indexers/<name>/` and restart.

- Plugins that offer files are downloaded by Readlyst itself, zips included. Plugins that offer torrents need qBittorrent connected.
- Results are scored like Prowlarr's, so only an exact title and author match downloads by itself.
- **Check for update** installs a newer version only if its publisher signed it.
- Each plugin runs in its own process, without access to your files, environment, keys or database. It is not a complete sandbox: a dishonest plugin could still open its own network connections, so install only code you trust.
- Not carried over from BookOrbit: account details, cover previews, automatic updates, and more than one address per plugin.

## Freeleech and VIP

Releases from private trackers say **Freeleech**, **Half freeleech**, **Not freeleech** or **VIP**. To be asked before anything that counts against your ratio is downloaded, turn on **Ask me first when it isn't freeleech** in **Settings > Requests**.

Some indexers in Prowlarr have a search setting of their own, such as MyAnonaMouse's **Search Type**. When that only allows freeleech or VIP, Prowlarr never passes the other results on. Readlyst can't show those, but says so on a request that finds nothing.

## MP3 to M4B

**Requests > M4B maker** joins the MP3s of an audiobook in your downloads folder into one M4B with chapters, then puts it in the Book Dock. Check the chapter titles and their order first, and pick the book on Hardcover to add its cover, series and description. The MP3s stay as they are.

To do this for every audiobook that arrives as MP3s, turn on **Turn MP3 audiobooks into one M4B** in **Settings > Requests**. If it can't be made, the MP3s are handed over instead. It works on the downloads folder, not on books already in BookOrbit.

## Manual search

If the automatic search finds nothing or only the wrong books, open the request and choose **Manual search**. Change the title or author, and Readlyst asks Prowlarr and your plugins with exactly those words. Every result in the right format is listed, including ones with a different title, and nothing downloads until you pick one.

## Magnet links

For a book your sources don't have, press **Add to Library** (or **Add the ebook** / **Add the audiobook**) and switch to **Magnet link**. The same option is on a request's own page and beside each book in a series' request list. Readlyst sends it to qBittorrent, follows it, and puts the finished book in the Book Dock like any other request.

- With **Both** picked there is a box for each format, and one you leave empty is searched for as usual. If one torrent has both, paste its link in both boxes.
- For a torrent with many books in it, Readlyst waits for its list of files, then has qBittorrent download only the book you asked for. If it isn't certain which that is, nothing is downloaded until you pick it under **Needs you**. A torrent that was already in qBittorrent keeps everything it was downloading.
- For a torrent with a whole series in it, open **Request books** on the series and press **One magnet for the series**. Every ticked book that's out is taken from that torrent, and a book's own link still wins if you give it one.
- Readlyst tells the books apart by the titles and series numbers in the file and folder names. If it isn't certain about one, that request waits under **Needs you** and lists what's in the torrent, so you can pick. The others carry on.
- Files are only ever copied out of a shared torrent while another request still needs it, even if finished downloads are set to move.
- If qBittorrent already has that torrent, Readlyst follows the one that's there.
- qBittorrent saves it to its default folder, or the one set for the category under **Settings > Downloads**. That has to be inside the downloads folder Readlyst can see.
- Only the torrent's hash and name are kept, not the link, since links can carry a private tracker key.

## How a request works

The Requests page lists each book once, with the state of its ebook and audiobook beside it. Press a format for its own options. A book is listed under **Needs you** if either format does.

1. **Add to Library** searches Prowlarr and your plugins for the ebook, the audiobook or both.
2. A release whose title and author match exactly is sent to Prowlarr's download client. Anything less certain waits for you to pick.
3. When the download finishes, Readlyst places it in BookOrbit's Book Dock.
4. You import it in BookOrbit. Readlyst notices within about half a minute and marks the request completed, with a link to the book.

Torrents are copied so they keep seeding, and Usenet downloads are moved. You can change that in Settings. If nothing is found, Readlyst looks again twice a day, or daily for a book that isn't out yet.

If a book leaves the Book Dock and never reaches BookOrbit, because its file was deleted for example, the request moves to **Needs you**. You can search for it again, copy the download again, or mark it as imported. **Clear completed** empties the completed list and touches no files.

Press **Remind me** on a book that isn't found yet to change how often it is looked for, or to be reminded to look elsewhere. On the day you pick, the book moves to **Needs you** if it's still missing. Reminders show in Readlyst only.

### Without qBittorrent or SABnzbd connected

Readlyst watches the downloads folder for a name that matches the release and waits until its files have been unchanged for two minutes. Have your client keep unfinished downloads in a separate folder. If the name doesn't match, open the request and choose **Pick the files myself**.

## Good to know

- Libraries sync every six hours, when you press **Sync now**, and every ten minutes while something waits in the Book Dock.
- Discover is saved and fetched again every 24 hours. Settings has other intervals. Hardcover allows a free account 5,000 API requests a day.
- Hardcover and BookOrbit both say their APIs can still change, so an update on their side may need one here.
- Settings, including your keys, are stored unencrypted in `./data/readlyst.db`. Keep that folder private, and put Readlyst behind HTTPS if you open it to the internet.
- Forgotten password: stop the container and delete `./data/readlyst.db`. That clears settings and requests, not your books.

## Development

Node 22.19 or later. `npm install`, then `npm run build`, `npm test` and `npm run check`.

`npm run fake-hardcover` starts a stand-in Hardcover with invented books. It needs `HARDCOVER_SCHEMA` set to `schema.graphql` from [hardcover-docs](https://github.com/hardcoverapp/hardcover-docs). Point Readlyst at it with `HARDCOVER_API_URL=http://localhost:8790` and use the token `demo-token`.
