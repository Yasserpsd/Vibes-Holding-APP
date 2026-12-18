import { requireOptionalNativeModule } from 'expo';
import * as FileSystem from 'expo-file-system/legacy';

import { PHOTO_MAX_BYTES, pictureApi, type MyPicture } from '@/api/picture';
import { env } from '@/config/env';
import { t } from '@/i18n';
import { versionAtLeast } from '@/lib/nativeShellRules';

/**
 * The member's own photo from the phone (M315 «صورتي», M366 the camera beside it). The photo picker is native and
 * arrived with the 1.4.0 binaries; an older binary falls back to the document picker it already has, and one without
 * either offers nothing (a missing native module must never be required — memory «ota-native-module-crash»).
 *
 * The camera: the same native module, but the binaries before 2.0.1 were built WITHOUT the camera permission sentence
 * (`cameraPermission: false` in app.config.ts) and iOS closes an app that opens the camera without it. So the camera is
 * offered only on a binary of 2.0.1 or later (the installed binary's own version, never the bundle's).
 */
const imagePicker = requireOptionalNativeModule('ExponentImagePicker')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-image-picker') as typeof import('expo-image-picker'))
  : null;
const documentPicker = requireOptionalNativeModule('ExpoDocumentPicker')
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('expo-document-picker') as typeof import('expo-document-picker'))
  : null;

/** The first binary that carries the camera permission sentence. */
export const CAMERA_FROM = '2.0.1';

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };
const KNOWN = Object.values(TYPES);

export type PickedPhoto = { uri: string; mimeType: string; size: number };

/** A picture can be chosen from the phone on this binary. */
export const canPickPhoto = Boolean(imagePicker ?? documentPicker);

/** The camera can be opened on this binary. */
export function canTakePhoto(): boolean {
  return Boolean(imagePicker) && versionAtLeast(env.binaryVersion, CAMERA_FROM);
}

/** One picture from the phone: the photo library (cut square and shrunk by the system) or, on an older binary, a file. */
export async function pickPhoto(): Promise<PickedPhoto | null> {
  if (imagePicker) {
    const result = await imagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return null;
    return { uri: asset.uri, mimeType: asset.mimeType && KNOWN.includes(asset.mimeType) ? asset.mimeType : 'image/jpeg', size: asset.fileSize ?? 0 };
  }
  if (!documentPicker) return null;
  const result = await documentPicker.getDocumentAsync({ type: ['image/jpeg', 'image/png'], copyToCacheDirectory: true, multiple: false });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  const extension = (asset.name.split('.').pop() ?? '').toLowerCase();
  return { uri: asset.uri, mimeType: asset.mimeType && KNOWN.includes(asset.mimeType) ? asset.mimeType : (TYPES[extension] ?? 'image/jpeg'), size: asset.size ?? 0 };
}

/** M366: a new photo with the camera (front camera, cut square). Throws a readable error when the camera is refused. */
export async function takePhoto(): Promise<PickedPhoto | null> {
  if (!imagePicker || !canTakePhoto()) return null;
  const permission = await imagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error(t('account.picture.cameraDenied'));
  const result = await imagePicker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8, cameraType: imagePicker.CameraType.front });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  return { uri: asset.uri, mimeType: asset.mimeType && KNOWN.includes(asset.mimeType) ? asset.mimeType : 'image/jpeg', size: asset.fileSize ?? 0 };
}

/** Sends a picked picture as his photo (the server cuts it square and keeps a copy in «ملفاتي»). */
export async function sendPhoto(picked: PickedPhoto): Promise<MyPicture> {
  if (picked.size > PHOTO_MAX_BYTES) throw new Error(t('account.picture.tooBig'));
  const body = await FileSystem.readAsStringAsync(picked.uri, { encoding: FileSystem.EncodingType.Base64 });
  if (body.length * 0.75 > PHOTO_MAX_BYTES) throw new Error(t('account.picture.tooBig'));
  return pictureApi.upload(picked.mimeType, body);
}
