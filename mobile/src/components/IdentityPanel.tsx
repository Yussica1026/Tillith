import { useRef, useState } from 'react';
import { avatarFromFile, type Identity } from '../lib/identity';
import { Avatar } from './Avatar';

export function AvatarField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  async function pick(file?: File) {
    if (!file) return;
    setError('');
    try { onChange(await avatarFromFile(file)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '这张图片无法读取。'); }
    finally { if (input.current) input.current.value = ''; }
  }
  return <div className="identity-avatar">
    <Avatar src={value} size="large" />
    <div><span className="identity-avatar-label">{label}</span>
      <div className="identity-avatar-actions">
        <button type="button" className="text-button" onClick={() => input.current?.click()}>{value ? '更换' : '选择图片'}</button>
        {value && <button type="button" className="text-button" onClick={() => onChange('')}>移除</button>}
      </div>
      {error && <p className="message-error" role="alert">{error}</p>}
    </div>
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(event) => void pick(event.target.files?.[0])} />
  </div>;
}

export function IdentityPanel({ value, onChange }: { value: Identity; onChange: (value: Identity) => void }) {
  return <section className="identity-panel" aria-label="名字与头像">
    <h2>名字与头像</h2>
    <p className="field-help">只保存在这台设备，不会发给模型。留空就什么都不显示。</p>
    <div className="identity-row">
      <AvatarField label="对方头像" value={value.aiAvatar} onChange={(aiAvatar) => onChange({ ...value, aiAvatar })} />
      <label className="dialog-field options-field">对方的名字<input type="text" maxLength={40} value={value.aiName} onChange={(event) => onChange({ ...value, aiName: event.target.value })} /></label>
    </div>
    <div className="identity-row">
      <AvatarField label="我的头像" value={value.userAvatar} onChange={(userAvatar) => onChange({ ...value, userAvatar })} />
      <label className="dialog-field options-field">我的名字<input type="text" maxLength={40} value={value.userName} onChange={(event) => onChange({ ...value, userName: event.target.value })} /></label>
    </div>
  </section>;
}
