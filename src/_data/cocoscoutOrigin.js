// Where show pages load CocoScout's embed.js from. The live site uses
// cocoscout.com; set COCOSCOUT_ORIGIN=http://localhost:3000 when building to
// try a local CocoScout.
export default process.env.COCOSCOUT_ORIGIN || "https://cocoscout.com";
