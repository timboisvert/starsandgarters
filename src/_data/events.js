// The `events` global: content/events.json (a { "events": [...] } object edited
// via /admin), with each date's own poster, tagline and description taken
// from CocoScout when CocoScout has them for that date (lib/cocoscout.js says
// when the site's own copy wins). Poster filenames are rewritten to .webp to
// match the optimized images the build produces.
import { cocoscout } from "../../lib/cocoscout.js";

export default async function () {
    return (await cocoscout()).events;
}
