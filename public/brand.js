// The app's name and logo, kept in one place: the header, the sign-in page and the demo page.
// To use your own logo, put the image in public/img and return an <img> tag from these instead.

export const BRAND = 'Things to Book';

const plane = (size) =>
  `<span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="${size}" height="${size}"><path fill="currentColor" d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg></span>`;

/** Header: the plane mark and the name. */
export const brandHeader = () => `${plane(22)}<span class="wordmark">${BRAND}</span>`;

/** Sign-in and demo pages. */
export const brandHero = () => `${plane(34)}<h1 class="wordmark">${BRAND}</h1>`;
