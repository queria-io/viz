/** Decode standard Base64 without allocating a JavaScript array of characters. */
export function unbase64(text: string): Uint8Array {
  if ("fromBase64" in Uint8Array && typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(text);
  }
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; ++i) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const base64 = (bytes: Uint8Array): string => {
  let text = "";
  // Spread in chunks: one String.fromCharCode call with a large result overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
