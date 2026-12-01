// The `shows` global: content/shows.json (a { "shows": [...] } object edited
// via /admin), with each CocoScout-sold show's description, tagline and poster
// taken from CocoScout (lib/cocoscout.js says when the site's own copy wins).
// Poster filenames are rewritten to .webp to match the optimized images the
// build produces.
import { cocoscout } from "../../lib/cocoscout.js";

export default async function () {
    return (await cocoscout()).shows;
}
