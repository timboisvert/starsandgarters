// For every show whose ticket link goes to CocoScout, finds the CocoScout ticket
// page it lands on, so the show page can embed CocoScout's ticket card there
// instead of linking away. Exposed as the `cocoscout` global:
//   { "the-holly-problem": { org: "starsandgarters", page: "thehollyproblem" }, ... }
//
// Short links (cocoscout.com/t/CODE) are followed one redirect to read the page
// address. No API key is needed. A link that can't be resolved (CocoScout down,
// a typo) is left out, and that show keeps its plain "Buy Tickets" button.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PAGE = /^https?:\/\/(?:www\.)?cocoscout\.com\/tickets\/([a-z0-9-]+)\/([a-z0-9-]+)\/?(?:[?#].*)?$/i;
const SHORT = /^https?:\/\/(?:www\.)?cocoscout\.com\/t\/[a-z0-9]{4,12}(?:\/[a-z0-9-]+)?\/?$/i;

async function resolve(url) {
    const direct = url.match(PAGE);
    if (direct) return { org: direct[1], page: direct[2] };
    if (!SHORT.test(url)) return null;
    const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(8000) });
    const landed = (res.headers.get("location") || "").match(PAGE);
    return landed ? { org: landed[1], page: landed[2] } : null;
}

export default async function () {
    const { shows } = JSON.parse(readFileSync(join(__dirname, "../../content/shows.json"), "utf-8"));
    const out = {};
    await Promise.all(shows.map(async (show) => {
        if (!show.ticketUrl || !/cocoscout\.com\//i.test(show.ticketUrl)) return;
        try {
            const found = await resolve(show.ticketUrl);
            if (found) out[show.slug] = found;
            else console.warn(`[cocoscout] ${show.slug}: couldn't find a ticket page for ${show.ticketUrl}`);
        } catch (err) {
            console.warn(`[cocoscout] ${show.slug}: ${err.message}; keeping the Buy Tickets button`);
        }
    }));
    return out;
}
