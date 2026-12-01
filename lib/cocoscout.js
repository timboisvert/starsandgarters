// What the site takes from CocoScout at build time.
//
// The site decides which shows appear: a show is on the site only when it is in
// content/shows.json. For a show whose ticket link goes to CocoScout, CocoScout
// supplies the words and the picture: its description, tagline and poster
// replace the ones in shows.json, so a change made in CocoScout reaches the site
// on the next build. (CocoScout starts that build itself, through a webhook to a
// Vercel deploy hook, whenever a show's details change.)
//
// shows.json stays the fallback. Its copy is used when CocoScout has nothing
// for a field, when CocoScout can't be reached, and for any field the show
// lists in "keepSiteCopy", e.g. "keepSiteCopy": ["description", "poster"].
//
// Reads CocoScout's public pages only. No API key is needed.
import sharp from "sharp";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { rewritePosterExtensions } from "./posters.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ORIGIN = (process.env.COCOSCOUT_ORIGIN || "https://cocoscout.com").replace(/\/$/, "");

const PAGE = /^https?:\/\/(?:www\.)?cocoscout\.com\/tickets\/([a-z0-9-]+)\/([a-z0-9-]+)\/?(?:[?#].*)?$/i;
const SHORT = /^https?:\/\/(?:www\.)?cocoscout\.com\/t\/[a-z0-9]{4,12}(?:\/[a-z0-9-]+)?\/?$/i;
// A CocoScout sign-up sheet (cocoscout.com/s/CODE), as on a show with no
// tickets: the button links to it, and there is nothing to read or embed.
const SIGNUP = /^https?:\/\/(?:www\.)?cocoscout\.com\/s\//i;
const FIELDS = ["description", "tagline", "poster"];

// A show's ticket link -> the CocoScout ticket page it lands on. Short links
// (cocoscout.com/t/CODE) are followed one redirect to read the page address.
async function resolvePage(url) {
    const direct = url.match(PAGE);
    if (direct) return { org: direct[1], page: direct[2] };
    if (!SHORT.test(url)) return null;
    const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(8000) });
    const landed = (res.headers.get("location") || "").match(PAGE);
    return landed ? { org: landed[1], page: landed[2] } : null;
}

// The show's description, tagline and poster as CocoScout has them. Throws
// with the answer's status when CocoScout has no such page or turns the
// request away, so the build log says why a show kept the site's copy.
async function fetchAbout({ org, page }) {
    const res = await fetch(`${ORIGIN}/tickets/embed/${org}/${page}/about.json`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`about.json answered ${res.status}`);
    return res.json();
}

// Downloads a CocoScout poster and writes it as a resized WebP beside the
// site's own posters. The filename carries a hash of the poster's address,
// which changes when the poster does, so a new poster is never hidden by a
// cached old one. Returns the filename.
async function savePoster(page, posterUrl, outputDir) {
    const name = `cs-${page}-${createHash("sha1").update(posterUrl).digest("hex").slice(0, 8)}.webp`;
    const dir = path.join(outputDir, "posters");
    const dest = path.join(dir, name);
    if (existsSync(dest)) return name;
    const res = await fetch(posterUrl, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`poster ${res.status}`);
    mkdirSync(dir, { recursive: true });
    await sharp(Buffer.from(await res.arrayBuffer()))
        .resize({ width: 960, withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(dest);
    return name;
}

async function load(outputDir) {
    const { shows } = JSON.parse(readFileSync(path.join(ROOT, "content/shows.json"), "utf-8"));
    rewritePosterExtensions(shows);
    const links = {};
    const tally = { followed: 0, kept: 0, unreachable: 0 };
    const why = {};

    await Promise.all(shows.map(async (show) => {
        if (!show.ticketUrl || !/cocoscout\.com\//i.test(show.ticketUrl) || SIGNUP.test(show.ticketUrl)) return;
        let link;
        try {
            link = await resolvePage(show.ticketUrl);
        } catch (err) {
            console.warn(`[cocoscout] ${show.slug}: ${err.message}; keeping the Buy Tickets button`);
            return;
        }
        if (!link) {
            console.warn(`[cocoscout] ${show.slug}: couldn't find a ticket page for ${show.ticketUrl}`);
            return;
        }
        links[show.slug] = link;

        const keep = new Set(show.keepSiteCopy || []);
        if (FIELDS.every((f) => keep.has(f))) { tally.kept++; return; }
        let about;
        try {
            about = await fetchAbout(link);
        } catch (err) {
            why[err.message] = (why[err.message] || 0) + 1;
        }
        if (!about) { tally.unreachable++; return; }

        let took = false;
        for (const field of ["description", "tagline"]) {
            const value = typeof about[field] === "string" ? about[field].trim() : "";
            if (value && !keep.has(field)) { show[field] = value; took = true; }
        }
        if (about.poster_url && !keep.has("poster")) {
            try {
                show.poster = await savePoster(link.page, about.poster_url, outputDir);
                took = true;
            } catch (err) {
                console.warn(`[cocoscout] ${show.slug}: ${err.message}; using the site's own poster`);
            }
        }
        if (took) tally.followed++; else tally.kept++;
    }));

    const linked = Object.keys(links).length;
    if (linked) {
        console.log(`[cocoscout] ${linked} shows link to CocoScout: ${tally.followed} use its description or poster, ` +
            `${tally.kept} keep the site's copy, ${tally.unreachable} had nothing to read`);
        for (const [reason, count] of Object.entries(why)) console.warn(`[cocoscout] ${count} shows use the site's own copy: ${reason}`);
    }
    // The same summary, published at /cocoscout-sync.json, so whether the
    // last build read CocoScout can be checked without the build log.
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(path.join(outputDir, "cocoscout-sync.json"),
        JSON.stringify({ builtAt: new Date().toISOString(), linked, ...tally, why }, null, 2));
    return { shows, links };
}

// One read per build, shared by the data files that need it. The build calls
// refresh() first (eleventy.before) so it knows where the site is written.
let current;
export function refresh(outputDir = path.join(ROOT, "_site")) {
    current = load(outputDir);
    return current;
}
export function cocoscout() {
    return current || refresh();
}
