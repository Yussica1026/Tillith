import { managementRequest } from './api';

export type BackupPreview = {
  personas: string[];
  conversations: number;
  messages: Record<string, number>;
  knowledge_bases: string[];
  kb_documents: number;
  attachments: number;
  api_keys: number;
  cron_jobs: number;
};
export type BackupCheck = {
  valid: boolean;
  can_import: boolean;
  version_status: string;
  backup_version: string;
  current_version: string;
  backup_time: string;
  error: string;
  backup_summary: { has_config?: boolean; directories?: string[]; preview?: BackupPreview };
};
export type BackupResult = { imported_tables: Record<string, number>; imported_files: Record<string, number>; warnings: string[] };
type BackupTask = { status: 'pending' | 'processing' | 'completed' | 'failed'; progress?: { message?: string }; result?: BackupResult; error?: string };

// Matches MAX_DIRECT_UPLOAD_BYTES on the server.
export const MAX_BACKUP_UPLOAD_BYTES = 128 * 1024 * 1024;

export async function uploadBackup(file: File): Promise<string> {
  const body = new FormData();
  body.append('file', file);
  const result = await managementRequest('/backups/upload', { method: 'POST', body, signal: AbortSignal.timeout(10 * 60 * 1000) });
  return result.filename;
}

export function checkBackup(filename: string): Promise<BackupCheck> {
  return managementRequest(`/backups/${encodeURIComponent(filename)}/check`, { method: 'POST' });
}

// Data keys may only merge in personas, chats, knowledge bases and attachments.
export async function importBackup(filename: string, onProgress: (message: string) => void): Promise<BackupResult> {
  const { task_id } = await managementRequest(`/backups/${encodeURIComponent(filename)}/import`, { method: 'POST', body: JSON.stringify({ confirmed: true, mode: 'merge', content: 'data' }) });
  // The core can stop answering for minutes while it writes the pre-import
  // snapshot, so up to about ten minutes of missed checks are tolerated.
  for (let missed = 0; ;) {
    await new Promise(resolve => window.setTimeout(resolve, 1500));
    let task: BackupTask;
    try {
      task = await managementRequest(`/backups/tasks/${encodeURIComponent(task_id)}`);
      missed = 0;
    } catch (reason) {
      // Only network failures are retried; real errors from the core surface at once.
      if (!(reason instanceof Error) || !reason.message.startsWith('管理连接中断')) throw reason;
      if (++missed < 20) { onProgress('核心正在存导入前的快照，资料多时会久一点…'); continue; }
      throw new Error('一直没等到核心回应。导入可能还在后台进行，请过一会儿刷新会话列表查看，先不要重复导入。');
    }
    if (task.status === 'completed' && task.result) return task.result;
    if (task.status === 'failed') throw new Error(task.error || '导入没有完成，请查看核心日志。');
    if (task.progress?.message) onProgress(task.progress.message);
  }
}
