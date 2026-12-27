/** Code 128 bar and space widths (in modules) for symbol values 0 to 106; 106 is the stop pattern. */
const PATTERNS = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 ' +
  '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 ' +
  '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 ' +
  '114131 311141 411131 211412 211214 211232 2331112'
).split(' ');
const START_B = 104;
const STOP = 106;

/**
 * The module widths of a Code 128 barcode for printable ASCII text, in code set B, starting with a bar:
 * the start symbol, the characters, the mod-103 check symbol and the stop pattern.
 */
export function code128(text: string): number[] {
  if (!text.length || [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) > 126)) throw new Error('Code 128 set B takes printable ASCII only');
  const values = [...text].map((ch) => ch.charCodeAt(0) - 32);
  const check = values.reduce((sum, v, i) => sum + v * (i + 1), START_B) % 103;
  return [START_B, ...values, check, STOP].flatMap((v) => [...PATTERNS[v]].map(Number));
}

/**
 * PDF drawing operators for a barcode with its bars filled, at most `width` points wide (centred in it, with
 * modules no wider than `maxUnit`) and `height` tall from (x, y).
 */
export function barcodeOps(text: string, x: number, y: number, width: number, height: number, maxUnit = 1.5): string {
  const widths = code128(text);
  const modules = widths.reduce((a, b) => a + b, 0);
  const unit = Math.min(width / modules, maxUnit);
  const ops: string[] = [];
  let at = x + (width - unit * modules) / 2;
  widths.forEach((w, i) => {
    if (i % 2 === 0) ops.push(`${at.toFixed(3)} ${y.toFixed(2)} ${(w * unit).toFixed(3)} ${height.toFixed(2)} re`);
    at += w * unit;
  });
  return `0 g ${ops.join(' ')} f`;
}
