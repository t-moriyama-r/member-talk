/** ブラウザで描き直したJPEGだけを受け取る。撮影場所などの付加情報(Exif)が残る画像は断る。 */
export function checkJpeg(b: Uint8Array, maxBytes: number): string | null {
  if (b.length > maxBytes) return '画像が大きすぎます。';
  if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8) return '画像を読み取れませんでした。';
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return '画像を読み取れませんでした。';
    const m = b[i + 1]!;
    if (m === 0xda) return null; // ここから先は画素
    if (m === 0xe1 || m === 0xed || m === 0xfe) return '位置情報などが残っているため受け取れませんでした。';
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (len < 2) return '画像を読み取れませんでした。';
    i += 2 + len;
  }
  return '画像を読み取れませんでした。';
}
