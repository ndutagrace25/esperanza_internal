/**
 * Prints text from the frontend's RichTextEditor (TipTap JSON) into a PDF: headings,
 * bold/italic/underline/strikethrough, alignment and nested lists. PDFKit cannot align
 * lines that mix fonts, so lines are measured and placed here.
 */

type PdfDocument = PDFKit.PDFDocument;

export type RichTextNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown> | null;
  marks?: Array<{ type?: string }>;
  content?: RichTextNode[];
};

/** A word or a run of spaces with one style */
type Token = {
  text: string;
  font: string;
  underline: boolean;
  strike: boolean;
  width: number;
  isSpace: boolean;
};
type Line = { tokens: Token[]; /** Ends a paragraph, so it is never justified */ last: boolean };

export type RichTextOptions = {
  x: number;
  y: number;
  width: number;
  color: string;
  /** Lines never go below this */
  bottom: number;
  /** Starts a new page and returns the y to continue from */
  newPage: () => number;
};

const BODY_SIZE = 9.5;
const HEADING_SIZES: Record<number, number> = { 1: 14, 2: 12, 3: 10.5 };
const LINE_HEIGHT = 1.4;
const PARAGRAPH_GAP = 4;
const LIST_INDENT = 18;
const MAX_DEPTH = 20;

/** The document, or null when the text is plain (saved before the editor existed). */
export function parseRichText(value: string): RichTextNode | null {
  try {
    const parsed = JSON.parse(value) as RichTextNode | null;
    return parsed && parsed.type === "doc" ? parsed : null;
  } catch {
    return null;
  }
}

function toRoman(n: number): string {
  const numerals: Array<[number, string]> = [
    [100, "c"], [90, "xc"], [50, "l"], [40, "xl"],
    [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let rest = n;
  let result = "";
  for (const [value, numeral] of numerals) {
    while (rest >= value) {
      result += numeral;
      rest -= value;
    }
  }
  return result;
}

function toLetters(n: number): string {
  let rest = n;
  let result = "";
  while (rest > 0) {
    result = String.fromCharCode(97 + ((rest - 1) % 26)) + result;
    rest = Math.floor((rest - 1) / 26);
  }
  return result;
}

/** 1. then a. then i., the same as the editor shows */
function listNumber(n: number, orderedDepth: number): string {
  if (orderedDepth === 1) return `${n}.`;
  return orderedDepth === 2 ? `${toLetters(n)}.` : `${toRoman(n)}.`;
}

export function drawRichText(
  doc: PdfDocument,
  root: RichTextNode,
  options: RichTextOptions
): number {
  const { x: left, width: fullWidth, color, bottom, newPage } = options;
  let y = options.y;

  const measure = (text: string, font: string, size: number): number =>
    doc.font(font).fontSize(size).widthOfString(text);

  /** Break a paragraph's text into lines that fit */
  const layout = (
    node: RichTextNode,
    size: number,
    forceBold: boolean,
    maxWidth: number
  ): Line[] => {
    const lines: Line[] = [];
    let current: Token[] = [];
    let currentWidth = 0;
    const finishLine = (last: boolean): void => {
      while (current.at(-1)?.isSpace) current.pop();
      lines.push({ tokens: current, last });
      current = [];
      currentWidth = 0;
    };
    const add = (token: Token): void => {
      current.push(token);
      currentWidth += token.width;
    };

    for (const child of node.content ?? []) {
      if (child.type === "hardBreak") {
        finishLine(true);
        continue;
      }
      if (typeof child.text !== "string") continue;
      const marks = new Set((child.marks ?? []).map((mark) => mark.type));
      const bold = forceBold || marks.has("bold");
      const italic = marks.has("italic");
      const font =
        bold && italic
          ? "Helvetica-BoldOblique"
          : bold
            ? "Helvetica-Bold"
            : italic
              ? "Helvetica-Oblique"
              : "Helvetica";
      const make = (text: string, isSpace: boolean): Token => ({
        text,
        font,
        underline: marks.has("underline"),
        strike: marks.has("strike"),
        width: measure(text, font, size),
        isSpace,
      });

      for (const part of child.text.split(/([ \t\r\n]+)/)) {
        if (!part) continue;
        if (/^[ \t\r\n]/.test(part)) {
          const space = make(part.replace(/[\t\r\n]/g, " "), true);
          // A space at a wrap point is dropped
          if (current.length > 0 || lines.at(-1)?.last !== false) add(space);
          continue;
        }
        let word = make(part, false);
        if (currentWidth + word.width > maxWidth && current.length > 0) {
          finishLine(false);
        }
        // Longer than a whole line, such as a web address: split it
        while (word.width > maxWidth && word.text.length > 1) {
          let end = word.text.length - 1;
          while (end > 1 && measure(word.text.slice(0, end), font, size) > maxWidth) {
            end--;
          }
          add(make(word.text.slice(0, end), false));
          finishLine(false);
          word = make(word.text.slice(end), false);
        }
        add(word);
      }
    }
    finishLine(true);
    return lines;
  };

  const drawLine = (
    line: Line,
    lineX: number,
    maxWidth: number,
    size: number,
    align: unknown
  ): void => {
    const used = line.tokens.reduce((sum, token) => sum + token.width, 0);
    const free = Math.max(0, maxWidth - used);
    const spaces = line.tokens.filter((token) => token.isSpace).length;
    const stretch =
      align === "justify" && !line.last && spaces > 0 ? free / spaces : 0;
    let x =
      lineX + (align === "center" ? free / 2 : align === "right" ? free : 0);
    for (const token of line.tokens) {
      const width = token.width + (token.isSpace ? stretch : 0);
      doc.font(token.font).fontSize(size).fillColor(color);
      doc.text(token.text, x, y, { lineBreak: false });
      const rules = [
        ...(token.underline ? [y + size * 0.98] : []),
        ...(token.strike ? [y + size * 0.55] : []),
      ];
      for (const ruleY of rules) {
        doc.moveTo(x, ruleY).lineTo(x + width, ruleY).lineWidth(0.6).stroke(color);
      }
      x += width;
    }
  };

  /** `marker` is a bullet or number waiting to be printed beside the first line */
  const drawBlock = (
    node: RichTextNode,
    indent: number,
    marker: string | null
  ): void => {
    const level = node.type === "heading" ? Number(node.attrs?.["level"]) : 0;
    const size = HEADING_SIZES[level] ?? BODY_SIZE;
    const lineHeight = size * LINE_HEIGHT;
    const maxWidth = fullWidth - indent;
    const lines = layout(node, size, level > 0, maxWidth);
    if (level > 0) y += PARAGRAPH_GAP;
    // Keep a heading on the same page as the line after it
    if (level > 0 && y + lineHeight * lines.length + BODY_SIZE * 2 > bottom) {
      y = newPage();
    }
    lines.forEach((line, index) => {
      if (y + lineHeight > bottom) y = newPage();
      if (index === 0 && marker) {
        const markerWidth = measure(marker, "Helvetica", size);
        doc.fillColor(color).text(
          marker,
          left + Math.max(indent - markerWidth - 5, indent - LIST_INDENT),
          y,
          { lineBreak: false }
        );
      }
      drawLine(line, left + indent, maxWidth, size, node.attrs?.["textAlign"]);
      y += lineHeight;
    });
    y += PARAGRAPH_GAP;
  };

  const walk = (
    node: RichTextNode,
    indent: number,
    orderedDepth: number,
    depth: number
  ): void => {
    if (depth > MAX_DEPTH) return;
    for (const child of node.content ?? []) {
      if (child.type === "paragraph" || child.type === "heading") {
        drawBlock(child, indent, null);
      } else if (child.type === "bulletList" || child.type === "orderedList") {
        const ordered = child.type === "orderedList";
        const start = Number(child.attrs?.["start"] ?? 1) || 1;
        const innerDepth = orderedDepth + (ordered ? 1 : 0);
        (child.content ?? []).forEach((item, index) => {
          const marker = ordered ? listNumber(start + index, innerDepth) : "\u2022";
          const [first, ...rest] = item.content ?? [];
          if (first) drawBlock(first, indent + LIST_INDENT, marker);
          walk({ content: rest }, indent + LIST_INDENT, innerDepth, depth + 1);
        });
      } else {
        walk(child, indent, orderedDepth, depth + 1);
      }
    }
  };

  walk(root, 0, 0, 0);
  return y;
}
