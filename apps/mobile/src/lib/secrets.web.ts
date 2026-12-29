/** Development only: browsers have no keychain, so secrets are NOT protected on web. */
if (!__DEV__) throw new Error('Phone to Agent does not support the web. Use the iOS or Android app.');

export const getSecret = async (name: string) => localStorage.getItem(`secret.${name}`);
export const setSecret = async (name: string, value: string) => localStorage.setItem(`secret.${name}`, value);
export const deleteSecret = async (name: string) => localStorage.removeItem(`secret.${name}`);
