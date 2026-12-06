/**
 * Unified Ivory-White (#FFFDF5) RPG SVG Icon Atlas (inherited & extended from three-manor).
 * Zero emojis anywhere in the UI.
 */
export type IconName =
  | 'mail'
  | 'diary'
  | 'chat'
  | 'gift'
  | 'decor'
  | 'bag'
  | 'pond'
  | 'social'
  | 'rocket'
  | 'follow'
  | 'reset'
  | 'photo'
  | 'settings'
  | 'debug'
  | 'hide'
  | 'show'
  | 'sun'
  | 'cloud'
  | 'rain'
  | 'storm'
  | 'moon'
  | 'star_diamond'
  | 'compass'
  | 'close'
  | 'check'
  | 'plus'
  | 'minus'
  | 'send'
  | 'globe'
  | 'roof_auto'
  | 'roof_show'
  | 'roof_hide';

const ICON_PATHS: Record<IconName, string> = {
  mail: `
    <rect x="4.5" y="7.5" width="23" height="17" rx="2.5"/>
    <path d="M5.5 9.2 L16 17.2 L26.5 9.2"/>
    <circle cx="16" cy="17.2" r="2.2" fill="#FFFDF5" fill-opacity="0.22"/>
    <path d="M5.5 23.2 L11.5 17.8 M26.5 23.2 L20.5 17.8" stroke-opacity="0.72"/>
  `,
  diary: `
    <path d="M7.5 5.5 H22.5 A2 2 0 0 1 24.5 7.5 V24.5 A2 2 0 0 1 22.5 26.5 H7.5 Z"/>
    <path d="M11 5.5 V26.5"/>
    <path d="M14.5 11.5 H20.8 M14.5 15.5 H20.8 M14.5 19.5 H18.5"/>
    <path d="M18.5 5.5 V10 L20 8.8 L21.5 10 V5.5" fill="#FFFDF5" fill-opacity="0.25"/>
  `,
  chat: `
    <path d="M6 8.5 A3 3 0 0 1 9 5.5 H23 A3 3 0 0 1 26 8.5 V18.5 A3 3 0 0 1 23 21.5 H14 L8.2 26 V21.5 H9 A3 3 0 0 1 6 18.5 Z"/>
    <path d="M16 10.2 L17.1 12.9 L19.8 14 L17.1 15.1 L16 17.8 L14.9 15.1 L12.2 14 L14.9 12.9 Z" fill="#FFFDF5" fill-opacity="0.26"/>
  `,
  gift: `
    <rect x="6" y="13" width="20" height="13" rx="2"/>
    <rect x="4.5" y="9.5" width="23" height="3.8" rx="1.2"/>
    <path d="M16 9.5 V26"/>
    <path d="M16 9.5 C13.2 5.2 9.2 6.2 10.5 8.8 C11.2 10 13.8 9.6 16 9.5 Z"/>
    <path d="M16 9.5 C18.8 5.2 22.8 6.2 21.5 8.8 C20.8 10 18.2 9.6 16 9.5 Z"/>
  `,
  decor: `
    <path d="M5.5 15 L16 6.2 L26.5 15"/>
    <path d="M9 13.5 V25 H23 V13.5"/>
    <rect x="13" y="18" width="6" height="7" rx="1"/>
    <path d="M21 7.5 V11.2"/>
  `,
  bag: `
    <path d="M8 11.5 H24 L25.5 25.5 H6.5 Z"/>
    <path d="M12 11.5 V9.5 A4 4 0 0 1 20 9.5 V11.5"/>
    <path d="M12 16.5 H20" stroke-opacity="0.72"/>
  `,
  pond: `
    <path d="M7.5 16 C11 10.8 18 10.2 22.5 16 C18 21.8 11 21.2 7.5 16 Z" fill="#FFFDF5" fill-opacity="0.16"/>
    <path d="M22.5 16 L27 12 V20 Z"/>
    <circle cx="12.6" cy="15.2" r="1.2" fill="#FFFDF5"/>
    <path d="M5.5 24 C9 22.5 13 22.5 16 24 C19 25.5 23 25.5 26.5 24" stroke-opacity="0.72"/>
  `,
  social: `
    <circle cx="12" cy="12" r="3.6"/>
    <path d="M6.2 24.5 C6.2 20.4 8.8 18.2 12 18.2 C15.2 18.2 17.8 20.4 17.8 24.5"/>
    <circle cx="21" cy="13" r="3"/>
    <path d="M18.2 24.5 C18.5 21.2 20.4 19.2 22.8 19.2 C24.6 19.2 26 20.6 26.4 23"/>
  `,
  rocket: `
    <path d="M16 4.5 C20.5 8.5 21 15.2 20 20.5 H12 C11 15.2 11.5 8.5 16 4.5 Z"/>
    <circle cx="16" cy="13.2" r="2.3"/>
    <path d="M12 17 L8 21.5 L12.2 20.5 M20 17 L24 21.5 L19.8 20.5"/>
    <path d="M14 23.2 L16 26.8 L18 23.2"/>
  `,
  follow: `
    <circle cx="16" cy="16" r="7.5"/>
    <circle cx="16" cy="16" r="2.2" fill="#FFFDF5"/>
    <path d="M16 4.5 V8 M16 24 V27.5 M4.5 16 H8 M24 16 H27.5"/>
  `,
  reset: `
    <path d="M8.5 12.5 A8.5 8.5 0 1 1 8.2 19.5"/>
    <path d="M8.5 7.5 V12.8 H13.8"/>
  `,
  photo: `
    <rect x="4.5" y="9.5" width="23" height="16" rx="2.8"/>
    <path d="M11 9.5 L12.8 6.5 H19.2 L21 9.5"/>
    <circle cx="16" cy="17.5" r="4.5"/>
    <circle cx="22.8" cy="13.2" r="1" fill="#FFFDF5"/>
  `,
  settings: `
    <circle cx="16" cy="16" r="4.2"/>
    <path d="M16 5.5 V8.2 M16 23.8 V26.5 M5.5 16 H8.2 M23.8 16 H26.5 M8.6 8.6 L10.6 10.6 M21.4 21.4 L23.4 23.4 M23.4 8.6 L21.4 10.6 M10.6 21.4 L8.6 23.4"/>
    <circle cx="16" cy="16" r="8.2" stroke-dasharray="3.2 2.4" stroke-opacity="0.72"/>
  `,
  debug: `
    <rect x="6" y="7" width="20" height="18" rx="2.5"/>
    <path d="M10.5 13 L14 16 L10.5 19 M16.5 19 H21.5"/>
  `,
  hide: `
    <path d="M4.5 16 C8 10.5 12 9 16 9 C20 9 24 10.5 27.5 16 C24 21.5 20 23 16 23 C12 23 8 21.5 4.5 16 Z"/>
    <circle cx="16" cy="16" r="3"/>
    <path d="M6.5 25.5 L25.5 6.5"/>
  `,
  show: `
    <path d="M4.5 16 C8 10.5 12 9 16 9 C20 9 24 10.5 27.5 16 C24 21.5 20 23 16 23 C12 23 8 21.5 4.5 16 Z"/>
    <circle cx="16" cy="16" r="3.4"/>
  `,
  sun: `
    <circle cx="16" cy="16" r="5.2"/>
    <path d="M16 5 V8.2 M16 23.8 V27 M5 16 H8.2 M23.8 16 H27 M8.4 8.4 L10.7 10.7 M21.3 21.3 L23.6 23.6 M23.6 8.4 L21.3 10.7 M10.7 21.3 L8.4 23.6"/>
  `,
  cloud: `
    <path d="M9.5 22.5 H22.8 A4.2 4.2 0 0 0 23.4 14.2 A5.8 5.8 0 0 0 12.4 11.8 A4.6 4.6 0 0 0 9.5 22.5 Z"/>
  `,
  rain: `
    <path d="M9.5 18.8 H22.5 A3.8 3.8 0 0 0 23 11.4 A5.2 5.2 0 0 0 12.8 9.2 A4.2 4.2 0 0 0 9.5 18.8 Z"/>
    <path d="M11 22.2 L9.8 26 M16 22.2 L14.8 26 M21 22.2 L19.8 26"/>
  `,
  storm: `
    <path d="M9.5 18 H22.5 A3.8 3.8 0 0 0 23 10.8 A5.2 5.2 0 0 0 12.8 8.6 A4.2 4.2 0 0 0 9.5 18 Z"/>
    <path d="M17.2 18.5 L13.8 23 H16.8 L14.8 27.5"/>
    <path d="M10.5 21.5 L9.5 24.5 M21.8 21.5 L20.8 24.5" stroke-opacity="0.78"/>
  `,
  moon: `
    <path d="M21.8 19.6 A8.2 8.2 0 0 1 12.4 8.4 A8.2 8.2 0 1 0 21.8 19.6 Z"/>
    <path d="M22.5 8.2 L23.2 10 L25 10.7 L23.2 11.4 L22.5 13.2 L21.8 11.4 L20 10.7 L21.8 10 Z" fill="#FFFDF5" fill-opacity="0.4"/>
  `,
  star_diamond: `
    <path d="M16 5 L19 13 L27 16 L19 19 L16 27 L13 19 L5 16 L13 13 Z" fill="#FFFDF5" fill-opacity="0.28"/>
  `,
  compass: `
    <circle cx="16" cy="16" r="10"/>
    <path d="M19.8 12.2 L17.6 17.6 L12.2 19.8 L14.4 14.4 Z" fill="#FFFDF5" fill-opacity="0.26"/>
  `,
  close: `
    <path d="M9 9 L23 23 M23 9 L9 23"/>
  `,
  check: '<path d="M7.5 16.5 L13 22 L24.5 10.5"/>',
  plus: '<path d="M7.5 16 H24.5 M16 7.5 V24.5"/>',
  minus: '<path d="M7.5 16 H24.5"/>',
  send: `
    <path d="M5.5 15.5 L26 6.5 L20.5 25.5 L15.2 18.2 Z"/>
    <path d="M26 6.5 L15.2 18.2"/>
  `,
  globe: `
    <circle cx="16" cy="16" r="9.5"/>
    <ellipse cx="16" cy="16" rx="4.4" ry="9.5"/>
    <path d="M7 13 H25 M7 19 H25"/>
  `,
  roof_auto: `
    <path d="M5 15.5 L16 6.8 L27 15.5" fill="#FFFDF5" fill-opacity="0.16"/>
    <path d="M8.5 14.5 V24.5 H23.5 V14.5" stroke-opacity="0.86"/>
    <path d="M16 14.8 L17.2 17.6 L20 18.8 L17.2 20 L16 22.8 L14.8 20 L12 18.8 L14.8 17.6 Z" fill="#FFFDF5" fill-opacity="0.34"/>
  `,
  roof_show: `
    <path d="M5 15.5 L16 6.8 L27 15.5 Z" fill="#FFFDF5" fill-opacity="0.24"/>
    <path d="M21 8.4 V11.4"/>
    <path d="M8.5 15.5 V24.5 H23.5 V15.5"/>
    <rect x="13.5" y="19" width="5" height="5.5" rx="0.9"/>
  `,
  roof_hide: `
    <path d="M5.5 13.5 L16 5.6 L26.5 13.5" stroke-dasharray="2.8 2.4" stroke-opacity="0.72"/>
    <path d="M8.5 16.5 V24.5 H23.5 V16.5"/>
    <path d="M12.5 24.5 V19.5 H19.5 V24.5" stroke-opacity="0.78"/>
  `,
};

export function renderIconSvg(name: IconName, size = 24, extraClass = ''): string {
  const path = ICON_PATHS[name];
  return `<svg class="fish-icon ${extraClass}" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}
