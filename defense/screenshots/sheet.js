const sharp = require("sharp"); const path = require("path");
(async () => {
  const [out, ...files] = process.argv.slice(2); const W = 720, H = 450, cols = 3;
  const tiles = await Promise.all(files.map(async (f) => ({ input: await sharp(path.join("raw", f)).resize(W, H, { fit: "contain", position: "top", background: "#fff" }).png().toBuffer() })));
  const rows = Math.ceil(files.length / cols);
  await sharp({ create: { width: cols * (W + 10), height: rows * (H + 10), channels: 3, background: "#888" } })
    .composite(tiles.map((t, i) => ({ ...t, left: (i % cols) * (W + 10), top: Math.floor(i / cols) * (H + 10) }))).png().toFile(out);
})();
