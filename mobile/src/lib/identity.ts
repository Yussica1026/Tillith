import { createContext, useContext } from 'react';

// Names and avatars are chosen by the person using the app. Nothing is filled in
// by default, so an empty value means "show nothing" rather than a built-in name.
export type Identity = { aiName: string; userName: string; aiAvatar: string; userAvatar: string };
export const emptyIdentity: Identity = { aiName: '', userName: '', aiAvatar: '', userAvatar: '' };
const storageKey = 'tillith.identity';
const avatarSize = 160;

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : '';
}

function avatar(value: unknown): string {
  return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length < 400_000 ? value : '';
}

export function loadIdentity(): Identity {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return { aiName: text(value.aiName, 40), userName: text(value.userName, 40), aiAvatar: avatar(value.aiAvatar), userAvatar: avatar(value.userAvatar) };
  } catch { return emptyIdentity; }
}

export function saveIdentity(value: Identity): boolean {
  const clean = { aiName: text(value.aiName, 40), userName: text(value.userName, 40), aiAvatar: avatar(value.aiAvatar), userAvatar: avatar(value.userAvatar) };
  try { localStorage.setItem(storageKey, JSON.stringify(clean)); return true; }
  catch { return false; }
}

// Crop to a centred square and shrink, so a phone photo does not fill local storage.
export async function avatarFromFile(file: File): Promise<string> {
  if (!/^image\/(?:png|jpeg|webp|gif)$/.test(file.type)) throw new Error('请选择 PNG、JPG、WebP 或 GIF 图片。');
  if (file.size > 20 * 1024 * 1024) throw new Error('图片不能超过 20 MB。');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('这张图片无法读取。')); image.src = url; });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error('这张图片无法读取。');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = avatarSize;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前设备无法处理图片。');
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, avatarSize, avatarSize);
    return canvas.toDataURL('image/png');
  } finally { URL.revokeObjectURL(url); }
}

// Persona avatars are per server, since persona IDs are only unique on one core.
const personaAvatarKey = (storageId: string) => 'tillith.persona-avatars:' + storageId;
export function loadPersonaAvatars(storageId: string): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(personaAvatarKey(storageId)) || '{}');
    return Object.fromEntries(Object.entries(value).map(([id, image]) => [id, avatar(image)]).filter(([, image]) => image));
  } catch { return {}; }
}
export function savePersonaAvatar(storageId: string, personaId: string, value: string): boolean {
  const avatars = loadPersonaAvatars(storageId);
  if (avatar(value)) avatars[personaId] = value; else delete avatars[personaId];
  try { localStorage.setItem(personaAvatarKey(storageId), JSON.stringify(avatars)); return true; }
  catch { return false; }
}

export const IdentityContext = createContext<Identity>(emptyIdentity);
export const useIdentity = () => useContext(IdentityContext);

export function replyLabel(identity: Identity): string { return identity.aiName ? `${identity.aiName} 的回复` : '回复'; }
export function messageLabel(identity: Identity): string { return identity.userName ? `${identity.userName} 的消息` : '我的消息'; }
