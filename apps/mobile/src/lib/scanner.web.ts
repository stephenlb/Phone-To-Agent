/**
 * Safari cannot scan QR codes itself, so expo-camera uses WebAssembly there. By default that comes from
 * a public server, which the page's policy forbids. scripts/build-web.mjs puts it next to the page.
 */
import { setZXingModuleOverrides } from 'barcode-detector';

if (!__DEV__) {
  setZXingModuleOverrides({ locateFile: (file: string) => `${process.env.EXPO_BASE_URL ?? ''}/${file}` });
}
