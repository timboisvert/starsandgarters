// For every show whose ticket link goes to CocoScout, the CocoScout ticket page
// it lands on, so the show page can embed CocoScout's ticket card there instead
// of linking away. Exposed as the `cocoscout` global:
//   { "the-holly-problem": { org: "starsandgarters", page: "thehollyproblem" }, ... }
//
// A link that can't be resolved (CocoScout down, a typo) is left out, and that
// show keeps its plain "Buy Tickets" button. See lib/cocoscout.js.
import { cocoscout } from "../../lib/cocoscout.js";

export default async function () {
    return (await cocoscout()).links;
}
