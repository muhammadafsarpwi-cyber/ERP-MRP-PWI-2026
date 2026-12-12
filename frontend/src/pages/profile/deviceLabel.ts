/** Ordered: several browsers also mention Chrome or Safari in their user agent. */
const BROWSERS: Array<[RegExp, string]> = [
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Edg(A|iOS)?\//, 'Edge'],
  [/OPR\/|OPT\//, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];

const ANDROID_MAKERS: Array<[RegExp, string]> = [
  [/\bSM-|\bSAMSUNG\b/i, 'Samsung'],
  [/\bPixel\b/i, 'Google'],
  [/\bRedmi\b|\bPOCO\b|\bXiaomi\b/i, 'Xiaomi'],
  [/\bvivo\b/i, 'Vivo'],
  [/\bOPPO\b|\bCPH\d/i, 'Oppo'],
  [/\brealme\b|\bRMX\d/i, 'Realme'],
  [/\bInfinix\b/i, 'Infinix'],
  [/\bTECNO\b/i, 'Tecno'],
];

/** Chrome's privacy placeholder for the phone model. */
const HIDDEN_MODEL = 'K';

function describeDevice(ua: string, model: string): string {
  if (/iPhone/.test(ua)) return 'iPhone';
  // iPads report themselves as a Mac, but a Mac has no touch screen.
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) {
    const kind = /Mobile/.test(ua) ? 'Phone' : 'Tablet';
    const maker = ANDROID_MAKERS.find(([pattern]) => pattern.test(`${ua} ${model}`))?.[1];
    if (!maker) return model ? `Android ${kind} ${model}` : `Android ${kind === 'Phone' ? 'Mobile' : kind}`;
    return [maker, kind, model].filter(Boolean).join(' ');
  }
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux/.test(ua)) return 'Linux PC';
  return 'My Device';
}

/** A readable name for this device, e.g. "Samsung Phone SM-A155F (Chrome)" or "Windows PC (Edge)". */
export async function detectDeviceLabel(): Promise<string> {
  const ua = navigator.userAgent || '';
  // Chrome hides the phone model in the user agent but shares it on request.
  let model = '';
  try {
    const hints = await (navigator as any).userAgentData?.getHighEntropyValues?.(['model']);
    model = String(hints?.model || '').trim();
  } catch {
    /* not shared: use the user agent alone */
  }
  if (model === HIDDEN_MODEL) model = '';

  const browser = BROWSERS.find(([pattern]) => pattern.test(ua))?.[1];
  return `${describeDevice(ua, model)}${browser ? ` (${browser})` : ''}`.slice(0, 120);
}
