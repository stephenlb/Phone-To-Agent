/** Secrets live in the iOS Keychain / Android Keystore and never leave this device. */
import * as SecureStore from 'expo-secure-store';

const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export const getSecret = (name: string) => SecureStore.getItemAsync(name, options);
export const setSecret = (name: string, value: string) => SecureStore.setItemAsync(name, value, options);
export const deleteSecret = (name: string) => SecureStore.deleteItemAsync(name, options);
