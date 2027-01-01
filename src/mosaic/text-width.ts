export const SIZE = 12;

/** The width of a text in pixels, without layout: wide characters take a full em, digits and letters part of one. */
export const widthOf = (text: string): number =>
  [...text].reduce((w, c) => w + (/[.,:\s]/.test(c) ? 0.3 : c.charCodeAt(0) < 256 ? 0.6 : 1), 0) * SIZE;
