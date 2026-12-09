// Used by both the classic browser script and the agent's graph layout.
(() => {
  const BOX = { height: 46, min: 110, char: 9, pad: 36, gap: 70, line: 20 };
  const SHAPES = ["rect", "oval", "diamond", "cylinder", "text"];
  const boxWidth = text => Math.max(BOX.min, [...(text || "")].length * BOX.char + BOX.pad);

  // Break between words, or inside a word only when it won't fit on a row.
  function wrap(text, max) {
    const rows = [];
    let row = "";
    for (let word of text.split(" ")) {
      while ([...word].length > max) {
        if (row) rows.push(row);
        row = "";
        rows.push([...word].slice(0, max).join(""));
        word = [...word].slice(max).join("");
      }
      if (row && [...row].length + 1 + [...word].length > max) { rows.push(row); row = word; }
      else row = row ? `${row} ${word}` : word;
    }
    if (row || !rows.length) rows.push(row);
    return rows;
  }

  function boxSize(node) {
    const text = node.text || "", roomy = node.shape === "diamond" ? 44 : node.shape === "oval" ? 16 : 0;
    const w = node.w ?? boxWidth(text) + roomy;
    const rows = node.w ? wrap(text, Math.max(4, Math.floor((w - 20 - roomy) / BOX.char))) : [text];
    return { w, h: Math.max(node.h ?? (node.shape === "diamond" ? 62 : BOX.height), rows.length * BOX.line + 22), rows };
  }

  const geometry = { BOX, SHAPES, boxWidth, boxSize, wrap };
  if (typeof module === "object") module.exports = geometry;
  else window.GraphGeometry = geometry;
})();
