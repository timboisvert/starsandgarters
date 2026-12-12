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
// for a field and for any field the show lists in "keepSiteCopy", e.g.
// "keepSiteCopy": ["description", "poster"].
//
// When CocoScout can't be read at all (it's down, it times out, or it says
// too many requests), the build stops instead of publishing the fallback, so
// the last good site stays up (Tim, 2026-11-30). Set COCOSCOUT_OPTIONAL=1 to
// build with the site's own copy anyway; the dev server always does.
//
// One night can have its own art and words too. CocoScout lists each show's
// coming dates with the poster, tagline and description a date has of its
// own; an event in content/events.json on the same day (and time, when the
// show plays twice) takes them the same way, and "keepSiteCopy" on the event
// pins its fields the same way. A date with nothing of its own changes
// nothing.
//
// One request does it: CocoScout publishes every announced show of the box
// office in one file (/tickets/embed/<box office>.json), with the short link
// codes that lead to each. Only a show that isn't in that file is asked about
// on its own (and a CocoScout without the file is asked show by show, two
// requests each, as this first worked).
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
// The theater's box office on CocoScout: cocoscout.com/tickets/<this>.
const BOX_OFFICE = (process.env.COCOSCOUT_BOX_OFFICE || "starsandgarters").toLowerCase();

const PAGE = /^https?:\/\/(?:www\.)?cocoscout\.com\/tickets\/([a-z0-9-]+)\/([a-z0-9-]+)\/?(?:[?#].*)?$/i;
const SHORT = /^https?:\/\/(?:www\.)?cocoscout\.com\/t\/([a-z0-9]{4,12})(?:\/[a-z0-9-]+)?\/?$/i;
// A CocoScout sign-up sheet (cocoscout.com/s/CODE), as on a show with no
// tickets: the button links to it, and there is nothing to read or embed.
const SIGNUP = /^https?:\/\/(?:www\.)?cocoscout\.com\/s\//i;
const FIELDS = ["description", "tagline", "poster"];

// CocoScout couldn't be read: not "it has nothing for this show", but no
// usable answer at all. The build stops on these.
class Unreachable extends Error {}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// CocoScout allows each address 300 requests in every five minutes, counted
// in fixed windows on the clock. How long until the next one starts.
const LIMIT_WINDOW = 5 * 60 * 1000;
let saidWaiting = false;
function untilLimitResets() {
    const wait = LIMIT_WINDOW - (Date.now() % LIMIT_WINDOW) + 2000 + Math.floor(Math.random() * 3000);
    if (!saidWaiting) {
        saidWaiting = true;
        console.warn(`[cocoscout] CocoScout says too many requests; waiting ${Math.round(wait / 1000)}s for its limit to reset`);
    }
    return wait;
}

// One request to CocoScout. A timeout, a dropped connection or a server
// error is tried again twice; "too many requests" waits for the limit to
// reset and is tried again once. Still no answer: Unreachable.
const count = { requests: 0, posters: 0 };
async function ask(url, options = {}, timeout = 8000, kind = "requests") {
    let problem;
    let waited = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
        count[kind]++;
        try {
            const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
            if (res.status === 429) {
                problem = "CocoScout said too many requests (429)";
                if (waited) break;
                waited = true;
                await pause(untilLimitResets());
                continue;
            }
            if (res.status < 500) return res;
            problem = `CocoScout answered ${res.status}`;
        } catch (err) {
            problem = err.name === "TimeoutError" ? "CocoScout didn't answer in time" : `CocoScout couldn't be reached (${err.cause?.code || err.message})`;
        }
        if (attempt < 3) await pause(attempt * 2000);
    }
    throw new Unreachable(problem);
}

// Each thing is asked of CocoScout once per run: shows that share a ticket
// page share the answer, and the dev server, which rebuilds on every save,
// doesn't spend CocoScout's request limit asking again.
const asked = new Map();
function once(key, read) {
    if (!asked.has(key)) asked.set(key, read());
    return asked.get(key);
}

// Every show the box office has announced, in one request: each as its own
// about.json has it, findable by its ticket page and by the code of any short
// link that leads to it. Null from a CocoScout that doesn't publish the file.
//
// The file's fingerprint (the SHA-256 of its bytes) is kept too. It goes out
// in /cocoscout-sync.json, where the hourly check compares it with the file
// as it is then: a difference means CocoScout changed and this site never
// rebuilt (.github/workflows/rebuild-when-stale.yml).
let listRead = null;
function fetchAll() {
    return once("every show", async () => {
        const res = await ask(`${ORIGIN}/tickets/embed/${BOX_OFFICE}.json`);
        if (!res.ok || !/json/i.test(res.headers.get("content-type") || "")) return null;
        let shows;
        try {
            const bytes = Buffer.from(await res.arrayBuffer());
            ({ shows } = JSON.parse(bytes.toString("utf-8")));
            listRead = createHash("sha256").update(bytes).digest("hex");
        } catch {
            throw new Unreachable("CocoScout's answer couldn't be read");
        }
        if (!Array.isArray(shows)) return null;
        const byPage = new Map();
        const byCode = new Map();
        const nightPages = new Set(); // the pages of single dates
        for (const about of shows) {
            byPage.set(String(about.page).toLowerCase(), about);
            for (const code of about.link_codes || []) byCode.set(String(code).toUpperCase(), about);
            for (const date of about.dates || []) nightPages.add(String(date.slug).toLowerCase());
        }
        return { byPage, byCode, nightPages };
    });
}

// A show's ticket link -> the CocoScout ticket page it lands on. Short links
// (cocoscout.com/t/CODE) are followed one redirect to read the page address.
function resolvePage(url) {
    const direct = url.match(PAGE);
    if (direct) return { org: direct[1], page: direct[2] };
    if (!SHORT.test(url)) return null;
    return once(`link ${url}`, async () => {
        const res = await ask(url, { method: "HEAD", redirect: "manual" });
        const landed = (res.headers.get("location") || "").match(PAGE);
        return landed ? { org: landed[1], page: landed[2] } : null;
    });
}

// The show's description, tagline and poster as CocoScout has them, or the
// status it answered with when it has no such page (404 until the show has
// had a date on the box office).
function fetchAbout({ org, page }) {
    return once(`about ${org}/${page}`, async () => {
        const res = await ask(`${ORIGIN}/tickets/embed/${org}/${page}/about.json`);
        if (!res.ok) return { status: res.status };
        try {
            return { about: await res.json() };
        } catch {
            throw new Unreachable("CocoScout's answer couldn't be read");
        }
    });
}

// Downloads a CocoScout poster and writes it as a resized WebP beside the
// site's own posters. The filename carries a hash of the poster's address,
// which changes when the poster does, so a new poster is never hidden by a
// cached old one. Returns the filename.
function savePoster(page, posterUrl, outputDir) {
    const name = `cs-${page}-${createHash("sha1").update(posterUrl).digest("hex").slice(0, 8)}.webp`;
    const dir = path.join(outputDir, "posters");
    const dest = path.join(dir, name);
    if (existsSync(dest)) return name;
    return once(`poster ${dest}`, async () => {
        const res = await ask(posterUrl, {}, 20000, "posters");
        if (!res.ok) throw new Error(`its poster answered ${res.status}`);
        mkdirSync(dir, { recursive: true });
        await sharp(Buffer.from(await res.arrayBuffer()))
            .resize({ width: 960, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toFile(dest);
        return name;
    });
}

// "9:30 PM" -> "21:30", the way CocoScout's starts_at writes the hour.
function clock(time) {
    const m = String(time || "").match(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i);
    if (!m) return null;
    const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
    return `${String(hour).padStart(2, "0")}:${m[2] || "00"}`;
}

// The CocoScout date an event is: the show's date on that day, at that time
// when it plays more than once.
function dateFor(about, event) {
    const day = (about.dates || []).filter((date) => String(date.starts_at).slice(0, 10) === event.date);
    if (day.length < 2) return day[0] || null;
    const at = clock(event.time);
    return day.find((date) => String(date.starts_at).slice(11, 16) === at) || null;
}

// "21:30" -> "9:30 PM", the way content/events.json writes a time.
function twelve(at) {
    const [hour, minute] = at.split(":").map(Number);
    return `${((hour + 11) % 12) + 1}:${String(minute).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

// A date's own name without its show's: "Claymation Christmas: Laugh-Along,
// Live!" is "Claymation Christmas" on the Laugh-Along, Live! pages.
function nightTitle(title, show, about) {
    let name = String(title || "").trim();
    for (const of of [show.title, about.title]) {
        if (!of) continue;
        if (name.toLowerCase().endsWith(`: ${of}`.toLowerCase())) name = name.slice(0, -of.length - 2).trim();
        else if (name.toLowerCase().startsWith(`${of}: `.toLowerCase())) name = name.slice(of.length + 2).trim();
    }
    return name;
}

// The site show a CocoScout date belongs to when the site has no event for
// it. Several site shows can sell on one CocoScout page (FUNHAÜS and its
// editions): the one named like the page, else the one that follows
// CocoScout for all its copy, else the first.
function showFor(about, sellers) {
    const plain = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "");
    return sellers.find((show) => plain(show.title) === plain(about.title))
        || sellers.find((show) => !(show.keepSiteCopy || []).length)
        || sellers[0];
}

async function load(outputDir, { optional = false } = {}) {
    const { shows } = JSON.parse(readFileSync(path.join(ROOT, "content/shows.json"), "utf-8"));
    rewritePosterExtensions(shows);
    let { events } = JSON.parse(readFileSync(path.join(ROOT, "content/events.json"), "utf-8"));
    rewritePosterExtensions(events);
    const links = {};
    const abouts = {};
    const nights = { matched: 0, followed: 0, added: [], dropped: [], retimed: [] };
    const tally = { followed: 0, kept: 0, unreachable: 0 };
    const why = {};
    const unreachable = {};
    // Shows whose ticket link leads to a CocoScout page that CocoScout's list
    // of announced shows doesn't have: taken down there, or not yet put up.
    const unannounced = new Set();
    // Unreachable is counted and settled after every show has been tried;
    // anything else is a real bug and stops the build as it always did.
    const missed = (err) => {
        if (!(err instanceof Unreachable)) throw err;
        unreachable[err.message] = (unreachable[err.message] || 0) + 1;
    };

    // Puts CocoScout's description, tagline and poster on a show or an event,
    // except what it keeps of its own. True when it took any.
    const take = async (entry, from, posterName, keep, label) => {
        let took = false;
        for (const field of ["description", "tagline"]) {
            const value = typeof from[field] === "string" ? from[field].trim() : "";
            if (value && !keep.has(field)) { entry[field] = value; took = true; }
        }
        if (from.poster_url && !keep.has("poster")) {
            try {
                entry.poster = await savePoster(posterName, from.poster_url, outputDir);
                took = true;
            } catch (err) {
                if (err instanceof Unreachable) missed(err);
                else console.warn(`[cocoscout] ${label}: ${err.message}; using the site's own poster`);
            }
        }
        return took;
    };

    const sold = shows.filter((show) => show.ticketUrl && /cocoscout\.com\//i.test(show.ticketUrl) && !SIGNUP.test(show.ticketUrl));
    count.requests = 0;
    count.posters = 0;

    // Every announced show at once. When even that can't be read, nothing
    // else is asked: the shows keep the site's copy, or the build stops.
    let all = null;
    let down = false;
    if (sold.length) {
        try {
            all = await fetchAll();
        } catch (err) {
            missed(err);
            down = true;
        }
    }
    const listed = ({ org, page }) => (all && org.toLowerCase() === BOX_OFFICE && all.byPage.get(page.toLowerCase())) || null;

    await Promise.all(sold.map(async (show) => {
        if (down) return;
        // In the one file: by the short link's code, or the page's own address.
        const direct = show.ticketUrl.match(PAGE);
        const short = show.ticketUrl.match(SHORT);
        let about = (direct && listed({ org: direct[1], page: direct[2] })) || (short && all?.byCode.get(short[1].toUpperCase())) || null;
        let link = about ? { org: BOX_OFFICE, page: about.page } : null;
        if (!link) {
            // Not in it (a show nobody has announced, a link the file doesn't
            // list), or no file: follow the link to its page.
            try {
                link = await resolvePage(show.ticketUrl);
            } catch (err) {
                missed(err);
                return;
            }
            if (!link) {
                console.warn(`[cocoscout] ${show.slug}: couldn't find a ticket page for ${show.ticketUrl}`);
                return;
            }
            about = listed(link);
        }
        links[show.slug] = link;
        if (about) abouts[show.slug] = about;
        // CocoScout's list was read and this show isn't in it. (A link to one
        // night's page says nothing about the show, so it doesn't count.)
        else if (all && link.org.toLowerCase() === BOX_OFFICE && !all.nightPages.has(link.page.toLowerCase())) unannounced.add(show.slug);

        const keep = new Set(show.keepSiteCopy || []);
        if (FIELDS.every((f) => keep.has(f))) { tally.kept++; return; }
        if (!about && all) {
            why["CocoScout hasn't announced the show"] = (why["CocoScout hasn't announced the show"] || 0) + 1;
        } else if (!about) {
            try {
                const answer = await fetchAbout(link);
                about = answer.about;
                if (!about) why[`about.json answered ${answer.status}`] = (why[`about.json answered ${answer.status}`] || 0) + 1;
            } catch (err) {
                missed(err);
            }
        }
        if (!about) { tally.unreachable++; return; }
        abouts[show.slug] = about;

        if (await take(show, about, link.page, keep, show.slug)) tally.followed++; else tally.kept++;
    }));

    // One night's own poster, tagline and description, for the event on the
    // site that is that date. Its show is the one its own ticket link leads
    // to, when it has one, or the show it belongs to.
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const taken = new Set();   // CocoScout dates the site has an event for
    const gone = new Set();    // coming events CocoScout no longer lists
    // The one way a night takes its own poster and words: only what `own`
    // names (see below), under what the event keeps.
    const nightOf = (date) => {
        const own = Array.isArray(date.own) ? new Set(date.own) : null;
        return own ? {
            description: own.has("description") ? date.description : null,
            tagline: own.has("tagline") ? date.tagline : null,
            poster_url: own.has("poster") ? date.poster_url : null,
        } : date;
    };
    await Promise.all(events.map(async (event) => {
        const short = String(event.ticketUrl || "").match(SHORT);
        const about = (short && all?.byCode.get(short[1].toUpperCase())) || abouts[event.show];
        const date = about && dateFor(about, event);
        if (!date) {
            // A coming date of a show CocoScout sells that CocoScout doesn't
            // list: canceled, moved, or never put on sale. It comes off the
            // calendar and homepage (Tim, 2026-12-04), unless that night is
            // sold or let in some other way, or says "keepOnSite". CocoScout
            // lists a show's next 60 dates; past those nothing is known.
            //
            // The same goes when CocoScout no longer lists the show at all
            // (Tim, 2026-12-09, after The Re:Up came down there and its Dec 11
            // stayed up here): every coming date of it comes off.
            const listed = about?.dates || [];
            const beyond = listed.length >= 60 && event.date > String(listed[listed.length - 1].starts_at).slice(0, 10);
            const elsewhere = event.ticketUrl && !/cocoscout\.com\//i.test(event.ticketUrl);
            if (all && (about || unannounced.has(event.show)) && event.date >= today && !beyond && !elsewhere && !event.freeAtDoor && !event.linkUrl && !event.keepOnSite) {
                gone.add(event);
                nights.dropped.push(`${event.show} ${event.date} ${event.time}`);
            }
            return;
        }
        nights.matched++;
        taken.add(date);
        // The hour is CocoScout's: it is what the ticket says.
        const at = String(date.starts_at).slice(11, 16);
        if (clock(event.time) !== at) {
            nights.retimed.push(`${event.show} ${event.date} ${event.time} is ${twelve(at)}`);
            event.time = twelve(at);
        }
        // Which CocoScout date this is, so a page for one night can open
        // checkout on that night.
        event.cocoscout = { org: BOX_OFFICE, page: about.page, date: date.key };
        // CocoScout fills a date in with its show's poster and words wherever
        // the date has none, and names what is the date's own in `own`. Only
        // those are the night's: the rest the event already has, from its
        // show or from its own copy here. A file without `own` lists only
        // what a date has of its own, as it did at first.
        if (await take(event, nightOf(date), date.slug, new Set(event.keepSiteCopy || []), `${event.show} on ${event.date}`)) nights.followed++;
    }));

    // The calendar and homepage follow CocoScout for the shows it sells
    // (Tim, 2026-12-04): a date added in CocoScout appears here without
    // anyone adding it to content/events.json, and a date CocoScout no
    // longer lists comes off. events.json still holds every other show's
    // dates, the past, and what a night has that CocoScout doesn't: its
    // title here, a page of its own, a pinned poster or description.
    events = events.filter((event) => !gone.has(event));
    if (all) {
        const sellers = new Map(); // CocoScout page -> the site shows sold there
        for (const show of sold) {
            const about = abouts[show.slug];
            if (!about || !links[show.slug]) continue;
            if (!sellers.has(about)) sellers.set(about, []);
            sellers.get(about).push(show);
        }
        for (const [about, shows] of sellers) {
            const show = showFor(about, shows);
            for (const date of about.dates || []) {
                if (taken.has(date)) continue;
                const starts = String(date.starts_at);
                const event = {
                    date: starts.slice(0, 10),
                    time: twelve(starts.slice(11, 16)),
                    show: show.slug,
                    cocoscout: { org: BOX_OFFICE, page: about.page, date: date.key },
                };
                // A night with a name of its own in CocoScout has it here too.
                const name = Array.isArray(date.own) && date.own.includes("title") ? nightTitle(date.title, show, about) : "";
                if (name) event.title = name;
                await take(event, nightOf(date), date.slug, new Set(), `${event.show} on ${event.date}`);
                events.push(event);
                nights.added.push(`${event.show} ${event.date} ${event.time}`);
            }
        }
    }
    // In order, as the pages that take the first coming date expect.
    const order = (event) => `${event.date} ${clock(event.time) || "00:00"}`;
    events = events.map((event, index) => ({ event, index }))
        .sort((a, b) => order(a.event).localeCompare(order(b.event)) || a.index - b.index)
        .map(({ event }) => event);
    for (const list of [nights.added, nights.dropped, nights.retimed]) list.sort();

    const problems = Object.entries(unreachable).map(([reason, count]) => `${reason}, ${count} ${count === 1 ? "time" : "times"}`).join("; ");
    if (problems && !optional) {
        throw new Error(`[cocoscout] Couldn't read CocoScout (${problems}). Stopping the build so the site stays as it is. ` +
            `To build with the site's own copy instead, set COCOSCOUT_OPTIONAL=1.`);
    }
    if (problems) console.warn(`[cocoscout] Couldn't read CocoScout (${problems}); those shows use the site's own copy and a plain Buy Tickets button`);

    const linked = Object.keys(links).length;
    if (linked) {
        console.log(`[cocoscout] ${linked} shows link to CocoScout: ${tally.followed} use its description or poster, ` +
            `${tally.kept} keep the site's copy, ${tally.unreachable} had nothing to read ` +
            `(${count.requests} ${count.requests === 1 ? "request" : "requests"}, ${count.posters} posters downloaded)`);
        for (const [reason, n] of Object.entries(why)) console.warn(`[cocoscout] ${n} ${n === 1 ? "show uses" : "shows use"} the site's own copy: ${reason}`);
        if (unannounced.size) console.warn(`[cocoscout] Not in CocoScout's list of announced shows, so no coming dates: ${[...unannounced].sort().join(", ")}`);
        console.log(`[cocoscout] ${nights.matched} events are dates CocoScout lists: ${nights.followed} use that date's own poster or words`);
        for (const [words, list] of [["added from CocoScout", nights.added], ["taken off, not in CocoScout", nights.dropped], ["given CocoScout's time", nights.retimed]]) {
            if (list.length) console.log(`[cocoscout] ${list.length} ${list.length === 1 ? "date" : "dates"} ${words}: ${list.join("; ")}`);
        }
    }
    // The same summary, published at /cocoscout-sync.json, so whether the
    // last build read CocoScout can be checked without the build log.
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(path.join(outputDir, "cocoscout-sync.json"),
        JSON.stringify({ builtAt: new Date().toISOString(), list: all ? listRead : null, linked, ...tally, why: { ...why, ...unreachable }, unannounced: [...unannounced].sort(), ...count, dates: nights }, null, 2));
    return { shows, links, events };
}

// One read per build, shared by the data files that need it. The build calls
// refresh() first (eleventy.before) so it knows where the site is written.
// optional: build with the site's own copy when CocoScout can't be read,
// instead of stopping.
const OPTIONAL = /^(1|true|yes)$/i.test(process.env.COCOSCOUT_OPTIONAL || "");
let current;
export function refresh(outputDir = path.join(ROOT, "_site"), { optional = false } = {}) {
    current = load(outputDir, { optional: optional || OPTIONAL });
    return current;
}
export function cocoscout() {
    return current || refresh();
}
