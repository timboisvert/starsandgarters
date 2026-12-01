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
for a field or can't be reached, and for any field listed in the show's
`keepSiteCopy`, e.g. `"keepSiteCopy": ["description", "poster"]`. See
`lib/cocoscout.js`.
