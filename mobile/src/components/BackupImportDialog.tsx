import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { safeError } from '../lib/api';
import { checkBackup, importBackup, MAX_BACKUP_UPLOAD_BYTES, uploadBackup, type BackupCheck, type BackupResult } from '../lib/backup-import';
import { Dialog } from './Dialog';

const TABLE_LABELS: Record<string, string> = {
  personas: '人格', persona_folders: '人格文件夹', conversations: '模型上下文', platform_message_history: '聊天消息',
  platform_sessions: '会话', webchat_threads: '对话分支', attachments: '附件', preferences: '会话偏好',
  chatui_projects: '项目', session_project_relations: '项目里的会话', umo_aliases: '会话别名',
  platform_stats: '平台统计', provider_stats: '模型用量统计', kb_knowledge_bases: '知识库', kb_kb_documents: '知识库文档', kb_kb_media: '知识库图片',
};

export function BackupImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [filename, setFilename] = useState('');
  const [check, setCheck] = useState<BackupCheck>();
  const [everything, setEverything] = useState(false);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<BackupResult>();
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const busy = pending !== '';

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    setError(''); setCheck(undefined); setResult(undefined); setFilename('');
    try {
      if (!file.name.toLowerCase().endsWith('.zip')) throw new Error('请选择 AstrBot 导出的 ZIP 备份。');
      if (file.size > MAX_BACKUP_UPLOAD_BYTES) throw new Error('备份超过 128 MB，请在管理后台的备份页面导入。');
      setPending('正在上传备份…');
      const name = await uploadBackup(file);
      if (!active.current) return;
      setPending('正在读取备份内容…');
      const checked = await checkBackup(name);
      if (!active.current) return;
      if (!checked.valid) throw new Error(checked.error || '这不是有效的 AstrBot 备份。');
      setFilename(name); setCheck(checked);
    } catch (reason) {
      if (active.current) setError(safeError(reason));
    } finally {
      if (active.current) setPending('');
    }
  }

  async function runImport() {
    if (busy || !check?.can_import) return;
    setError(''); setPending('正在保存导入前的快照…');
    try {
      const imported = await importBackup(filename, everything ? 'all' : 'data', message => { if (active.current) setPending(message); });
      if (active.current) { setResult(imported); onImported(); }
    } catch (reason) {
      if (active.current) setError(safeError(reason));
    } finally {
      if (active.current) setPending('');
    }
  }

  const preview = check?.backup_summary.preview;
  const messages = Object.entries(preview?.messages || {});
  const added = result ? Object.entries(result.imported_tables).filter(([, count]) => count > 0) : [];

  return <Dialog title="导入 AstrBot 备份" onClose={() => { if (!busy) onClose(); }}>
    {error && <p className="message-error" role="alert">{error}</p>}
    {!result && <>
      <p className="dialog-description">选择 AstrBot 管理后台导出的 ZIP，先看里面有什么，再合并进当前核心。已有的数据不会被覆盖，导入前会自动存一份快照。</p>
      <label className="dialog-field">选择备份文件<input type="file" accept=".zip,application/zip" disabled={busy} onChange={event => void readFile(event)} /></label>
      <p className="field-help">管理密钥需要 system 权限。只能导入同一大版本、且不比当前核心新的备份。</p>
    </>}
    {pending && <p className="field-help" role="status">{pending}</p>}
    {check && !result && <section>
      <p className="dialog-description">备份版本 {check.backup_version}（当前 {check.current_version}）{check.backup_time ? ` · ${check.backup_time.slice(0, 16).replace('T', ' ')}` : ''}</p>
      {!check.can_import && <p className="message-error" role="alert">这个备份来自更新的版本或不同的大版本，当前核心不能导入。</p>}
      {preview && <ul className="field-help">
        <li>人格 {preview.personas.length} 个{preview.personas.length ? `：${preview.personas.slice(0, 8).join('、')}${preview.personas.length > 8 ? ' 等' : ''}` : ''}</li>
        <li>模型上下文 {preview.conversations} 段</li>
        <li>聊天消息：{messages.length ? messages.map(([platform, count]) => `${platform} ${count} 条`).join('、') : '没有'}</li>
        <li>知识库 {preview.knowledge_bases.length} 个{preview.knowledge_bases.length ? `：${preview.knowledge_bases.join('、')}（${preview.kb_documents} 份文档）` : ''}</li>
        <li>附件 {preview.attachments} 个</li>
      </ul>}
      {messages.some(([platform]) => platform !== 'webchat') && <p className="field-help">QQ、微信等平台的聊天会一起导入，但只在管理后台的对话记录里看得到，不会出现在这里的会话列表。</p>}
      {(preview?.knowledge_bases.length ?? 0) > 0 && !everything && <p className="field-help">知识库用的向量模型不会跟着导入，导入后要在管理后台给它重新选一个向量模型。</p>}
      <label className="toggle-field"><input type="checkbox" checked={everything} disabled={busy} onChange={event => setEverything(event.target.checked)} /><span>同时导入模型线路、平台设置、插件和 MCP</span></label>
      <p className="field-help">{everything ? '会把备份里的模型线路和平台一起合进来，里面可能带着别人的 API Key；插件文件也会复制过来。已有的同名设置保持不变。' : `默认只导入人格、聊天、知识库和附件。${preview?.api_keys ? `备份里的 ${preview.api_keys} 个访问密钥、` : ''}${preview?.cron_jobs ? `${preview.cron_jobs} 个定时任务、` : ''}模型线路、插件和 MCP 都不会导入。`}</p>
      <div className="dialog-actions"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>取消</button><button type="button" className="primary-button" disabled={busy || !check.can_import} onClick={() => void runImport()}>{busy ? '正在导入…' : '合并导入'}</button></div>
    </section>}
    {result && <section>
      <p className="dialog-description">导入完成。{added.length ? '新加入：' : '备份里的内容这里都已经有了，没有新增。'}</p>
      {added.length > 0 && <ul className="field-help">{added.map(([table, count]) => <li key={table}>{TABLE_LABELS[table] || table}：{count}</li>)}</ul>}
      {result.warnings.length > 0 && <p className="message-error">{result.warnings.map(safeError).join('；')}</p>}
      <div className="dialog-actions"><button type="button" className="primary-button" onClick={onClose}>完成</button></div>
    </section>}
  </Dialog>;
}
