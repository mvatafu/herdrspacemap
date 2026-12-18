// Split reply markdown into text and fenced code segments: [{type:"text",text} | {type:"code",text,lang}].
export function splitBlocks(src) {
  const lines = String(src ?? "").split("\n");
  const out = [];
  let buf = [];
  let code = null; // {ch, n, lang, lines}
  const flush = () => { const t = buf.join("\n"); if (t.trim()) out.push({ type: "text", text: t }); buf = []; };
  for (const line of lines) {
    if (!code) {
      const m = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(line);
      if (m) { flush(); code = { ch: m[1][0], n: m[1].length, lang: m[2], lines: [] }; } else buf.push(line);
    } else {
      const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (m && m[1][0] === code.ch && m[1].length >= code.n) { out.push({ type: "code", text: code.lines.join("\n"), lang: code.lang }); code = null; } else code.lines.push(line);
    }
  }
  if (code) out.push({ type: "code", text: code.lines.join("\n"), lang: code.lang }); // unclosed fence runs to the end
  else flush();
  return out;
}

// Text shown as is through TextView.markdown (TextView.html drops <br>): every markdown mark and html tag escaped,
// each line ends in a hard break, blank lines become one paragraph break, leading spaces/tabs kept as non-breaking spaces.
export function literalMarkdown(text) {
  const lines = String(text ?? "").split("\n").map((l) => {
    const m = /^[ \t]*/.exec(l)[0];
    return m.replace(/\t/g, "    ").replace(/ /g, "&nbsp;") + l.slice(m.length).replace(/[!-\/:-@\[-`{-~]/g, "\\$&");
  });
  let out = "";
  let gap = false;
  for (const l of lines) {
    if (!/[^\s]/.test(l.replace(/&nbsp;/g, ""))) { gap = out !== ""; continue; }
    out += out === "" ? l : (gap ? "\n\n" : "\\\n") + l;
    gap = false;
  }
  return out;
}

// The app lays out a very long TextView one frame late: the feed shrinks for that frame, which throws the
// scroll position back up into the long message. So a long text is drawn as several shorter blocks.
export const LITERAL_MAX = 2000; // escaped characters per block (4000 was still fine when measured)

// Split text at line ends (an over-long line is cut) so each piece's literalMarkdown fits LITERAL_MAX.
export function literalChunks(text, max = LITERAL_MAX) {
  const out = [];
  let cur = null;
  let size = 0;
  const add = (piece, n) => {
    if (cur !== null && size + n + 2 <= max) { cur += "\n" + piece; size += n + 2; return; } // + 2: the line break
    if (cur !== null) out.push(cur);
    cur = piece;
    size = n;
  };
  for (const line of String(text ?? "").split("\n")) {
    const n = literalMarkdown(line).length;
    if (n <= max) { add(line, n); continue; }
    let piece = "";
    let len = 0;
    for (const ch of line) {
      const c = ch === "\t" ? 24 : ch === " " ? 6 : ch.length + 1; // the most this character can escape to
      if (len + c > max) { add(piece, len); piece = ""; len = 0; }
      piece += ch;
      len += c;
    }
    add(piece, len);
  }
  out.push(cur);
  return out;
}
