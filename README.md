# Stars & Garters

Static site built with Eleventy + Tailwind CSS.

## Commands

```sh
bun run dev    # Dev server with hot reload
bun run build  # Build to _site/
```

## Adding a show

Edit `src/_data/shows.json` and add a new entry with:
- `slug` - URL-friendly name
- `title` - Display name
- `schedule` - When it runs
- `poster` - Filename in /posters (or null)

## Shows sold on CocoScout

A show is on the site only if it is in `content/shows.json`. For a show whose
ticket link goes to CocoScout, the build takes its description, tagline and
poster from CocoScout, so a change made there reaches the site on the next
build. CocoScout starts that build itself (its `production.changed` webhook
points at a Vercel deploy hook).

The copy in `shows.json` is the fallback: it is used when CocoScout has nothing
for a field, and for any field listed in the show's `keepSiteCopy`, e.g.
`"keepSiteCopy": ["description", "poster"]`. See `lib/cocoscout.js`.

One date can have its own art and words. When a date in CocoScout has its own
poster, tagline or description, the event in `content/events.json` on that day
(and at that time, when the show plays twice a day) uses them. An event can
pin fields with `keepSiteCopy` the same way a show does. A date with nothing
of its own in CocoScout changes nothing on the site.

The calendar and homepage take these shows' coming dates from CocoScout too.
A date added in CocoScout appears on the next build without being added to
`content/events.json`, a date CocoScout no longer lists (canceled, moved, or
taken off sale) comes off, and a date's time is CocoScout's. `events.json`
still holds every other show's dates, past dates, and what one night has that
CocoScout doesn't: its title here, a page of its own, pinned art or words. An
event stays even though CocoScout doesn't list it when it is free at the
door, has a ticket link somewhere else, or says `"keepOnSite": true`. Each
build lists what it added, took off and retimed in its log and in
`/cocoscout-sync.json`.

If CocoScout can't be read at all (it is down, times out, or says too many
requests), the build stops and the last good site stays up. A brief hiccup is
retried first, and "too many requests" waits for CocoScout's limit to reset
(up to five minutes). To publish anyway with the site's own copy, set
`COCOSCOUT_OPTIONAL=1` for that build. `npm run dev` never stops for this.

Every build publishes what it read at `/cocoscout-sync.json`: how many shows
link to CocoScout, how many followed it, why any did not, and how many
requests it took.

The build reads every show from one CocoScout file,
`/tickets/embed/starsandgarters.json`, so it normally makes one request (plus
one poster download per show). A show that file doesn't list is asked about on
its own. CocoScout allows one address 300 requests every five minutes, so
don't run builds against the live CocoScout over and over from one place.
`COCOSCOUT_ORIGIN=http://localhost:3000` builds against a local one, and
`COCOSCOUT_BOX_OFFICE` names a different box office.
