// Read common image headers before asking the browser to allocate decoded pixels.
// Unrecognized or incomplete headers still receive the post-decode budget check.
export function readImageDimensions(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, count: number) =>
    String.fromCharCode(...bytes.subarray(at, at + count));
  if (
    bytes.length >= 24 &&
    text(0, 8) === "\x89PNG\r\n\x1a\n" &&
    text(12, 4) === "IHDR"
  )
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length >= 10 && ["GIF87a", "GIF89a"].includes(text(0, 6)))
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length >= 30 && text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    if (text(12, 4) === "VP8X")
      return {
        width:
          1 +
          view.getUint8(24) +
          (view.getUint8(25) << 8) +
          (view.getUint8(26) << 16),
        height:
          1 +
          view.getUint8(27) +
          (view.getUint8(28) << 8) +
          (view.getUint8(29) << 16),
      };
    if (text(12, 4) === "VP8 " && text(23, 3) === "\x9d\x01\x2a")
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    if (text(12, 4) === "VP8L" && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      return {
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1,
      };
    }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 3 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      while (bytes[at] === 0xff) at++;
      const marker = bytes[at++];
      if (marker === undefined || marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (at + 2 > bytes.length) break;
      const length = view.getUint16(at);
      if (length < 2 || at + length > bytes.length) break;
      if (
        length >= 7 &&
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      )
        return {
          width: view.getUint16(at + 5),
          height: view.getUint16(at + 3),
        };
      at += length;
    }
  }
  return null;
}
