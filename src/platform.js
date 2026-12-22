// Auf welchem Gerät läuft die App? Davon hängen die Texte und die Ordnerwahl ab.
const ua = navigator.userAgent;

export const APPLE = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);   // iPadOS meldet sich als Mac
export const ANDROID = /Android/.test(ua);

/** Am PC (Edge, Chrome) lässt sich der gewählte Ordner merken. */
export const CAN_REMEMBER = !APPLE && !ANDROID && typeof window.showDirectoryPicker === 'function';
