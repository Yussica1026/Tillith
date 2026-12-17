// Preview build only (VITE_DEMO=1): stands in for the core inside the browser, so
// the interface can be tried without a server. Replies come from an
// OpenAI-compatible API the tester fills in; nothing is added to the messages.
// Never part of the app.
import { loadProfiles, saveProfile } from './lib/profiles';

type Row = { id: number; sender_id: string; content: { type: string; message: { type: string; text: string }[]; reasoning?: string } };
type ApiConfig = { baseUrl: string; apiKey: string; model: string; models: string[] };
const now = () => new Date().toISOString();
const sessions = new Map<string, { title: string; updated: string; history: Row[] }>();
let nextId = 1;
let sessionCount = 0;
const row = (role: 'user' | 'bot', text: string, reasoning = ''): Row => ({ id: nextId++, sender_id: role, content: { type: role === 'user' ? 'user' : 'bot', message: [{ type: 'plain', text }], ...(reasoning ? { reasoning } : {}) } });

// The key stays in this tab only; the address and model are remembered.
function readConfig(): ApiConfig {
  let saved: Partial<ApiConfig> = {};
  let apiKey = '';
  try { saved = JSON.parse(localStorage.getItem('tillith.preview-api') || '{}'); } catch { /* start empty */ }
  try { apiKey = sessionStorage.getItem('tillith.preview-api-key') || ''; } catch { /* start empty */ }
  return { baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl : '', apiKey, model: typeof saved.model === 'string' ? saved.model : '', models: Array.isArray(saved.models) ? saved.models.filter((item): item is string => typeof item === 'string') : [] };
}
let config = readConfig();
function writeConfig(next: ApiConfig) {
  config = next;
  try { localStorage.setItem('tillith.preview-api', JSON.stringify({ baseUrl: next.baseUrl, model: next.model, models: next.models })); } catch { /* memory only */ }
  try { sessionStorage.setItem('tillith.preview-api-key', next.apiKey); } catch { /* memory only */ }
}
function endpoint(path: string): string {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  return (/\/v\d+$/.test(base) ? base : base + '/v1') + path;
}

function ok(data: unknown) { return new Response(JSON.stringify({ status: 'ok', data }), { headers: { 'Content-Type': 'application/json' } }); }
function sessionRow(id: string) { const item = sessions.get(id)!; return { session_id: id, display_name: item.title, updated_at: item.updated, platform_id: 'webchat', creator: 'preview' }; }

function answer(path: string, method: string, body: unknown): Response {
  const [route] = path.split('?');
  if (route === '/tillith/profile') return ok({ app: 'Tillith', username: 'preview' });
  if (route === '/chat/sessions') return ok({ sessions: [...sessions.keys()].map(sessionRow), total: sessions.size });
  if (route === '/chat/sessions/new') { const id = 'preview-' + ++sessionCount; sessions.set(id, { title: '新的对话', updated: now(), history: [] }); return ok(sessionRow(id)); }
  const session = route.match(/^\/chat\/sessions\/([^/]+)$/);
  const id = session && decodeURIComponent(session[1]);
  if (id && sessions.has(id)) {
    if (method === 'GET') return ok({ session: sessionRow(id), history: sessions.get(id)!.history, has_more: false, active_runs: [] });
    if (method === 'DELETE') sessions.delete(id);
    if (method === 'PATCH' && body && typeof (body as { display_name?: unknown }).display_name === 'string') sessions.get(id)!.title = (body as { display_name: string }).display_name;
    return ok({});
  }
  if (route === '/tillith/session-meta') return ok(method === 'GET' ? { items: [], has_more: false } : {});
  if (route === '/tillith/chat-options') return ok({ configs: [{ id: 'default', name: '默认配置' }], providers: config.models.map((model) => ({ id: model, name: model, model })), default_config_id: 'default' });
  if (/^\/tillith\/sessions\/[^/]+\/context$/.test(route)) return ok({ persona_id: null, worldbook_ids: [], memory_enabled: false, memory_tools_enabled: false });
  if (route === '/tillith/persona-options') return ok({ personas: [] });
  if (route === '/tillith/worldbooks') return ok({ worldbooks: [] });
  if (route === '/tillith/memories') return ok({ memories: [] });
  return ok({ items: [], has_more: false, sessions: [], personas: [], worldbooks: [], memories: [], sources: [] });
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const index = url.pathname.indexOf('/api/v1/');
  if (url.origin !== location.origin || index < 0) return realFetch(input, init);
  let body: unknown;
  try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
  return answer(url.pathname.slice(index + 7) + url.search, (init?.method || 'GET').toUpperCase(), body);
};

function history(rows: Row[]) {
  return rows.map((item) => ({ role: item.sender_id === 'user' ? 'user' : 'assistant', content: item.content.message.map((part) => part.text).join('') }));
}

class PreviewSocket extends EventTarget {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  private controller = new AbortController();
  constructor(_url: string | URL) { super(); setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open')); }, 30); }
  private emit(value: unknown) { if (this.readyState === 1) this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(value) })); }
  send(data: string) {
    const command = JSON.parse(data);
    if (command.t === 'auth') { this.emit({ type: 'auth_ok' }); return; }
    const session = sessions.get(command.session_id);
    if (!session || !['send', 'regenerate'].includes(command.t)) { this.emit({ type: 'error', code: 'PREVIEW', data: '预览版只支持发送新消息。' }); return; }
    if (command.t === 'send') {
      const text = command.message?.filter((part: { type: string }) => part.type === 'plain').map((part: { text: string }) => part.text).join('') || '';
      const user = row('user', text);
      session.history.push(user);
      if (session.title === '新的对话' && text.trim()) session.title = text.trim().slice(0, 20);
      this.emit({ type: 'user_message_saved', data: { id: user.id } });
    } else {
      while (session.history.length && session.history[session.history.length - 1].sender_id !== 'user') session.history.pop();
    }
    void this.reply(session, command.selected_model || config.model, command.flags?.enable_streaming !== false);
  }
  private async reply(session: { updated: string; history: Row[] }, model: string, stream: boolean) {
    if (!config.baseUrl.trim() || !config.apiKey.trim() || !model) {
      this.emit({ type: 'error', code: 'PREVIEW', data: '请先点右下角「测试 API」，填写接口地址、密钥和模型。' });
      return;
    }
    this.emit({ type: 'run_started', data: { run_id: 'preview-' + nextId } });
    let text = '', reasoning = '';
    try {
      const response = await realFetch(endpoint('/chat/completions'), {
        method: 'POST', signal: this.controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey.trim() },
        body: JSON.stringify({ model, stream, messages: history(session.history) }),
      });
      if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}：${(await response.text()).slice(0, 200)}`);
      if (stream && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const payload = line.replace(/^data:\s*/, '').trim();
            if (!line.startsWith('data:') || !payload || payload === '[DONE]') continue;
            const delta = JSON.parse(payload).choices?.[0]?.delta || {};
            const thought = delta.reasoning_content || delta.reasoning || '';
            if (thought) { reasoning += thought; this.emit({ type: 'plain', chain_type: 'reasoning', data: thought }); }
            if (delta.content) { text += delta.content; this.emit({ type: 'plain', chain_type: 'text', data: delta.content }); }
          }
        }
      } else {
        const message = (await response.json()).choices?.[0]?.message || {};
        reasoning = message.reasoning_content || message.reasoning || '';
        text = message.content || '';
        if (reasoning) this.emit({ type: 'plain', chain_type: 'reasoning', data: reasoning });
        this.emit({ type: 'plain', chain_type: 'text', data: text });
      }
    } catch (error) {
      if (this.controller.signal.aborted) return;
      const detail = error instanceof TypeError ? '连不上接口：地址不对，或接口不允许网页直接访问（跨域）。' : error instanceof Error ? error.message : '接口没有回复。';
      this.emit({ type: 'error', code: 'API', data: detail.split(config.apiKey).join('[已隐藏]') });
      return;
    }
    const bot = row('bot', text, reasoning);
    session.history.push(bot);
    session.updated = now();
    this.emit({ type: 'message_saved', data: { id: bot.id } });
    this.emit({ type: 'end' });
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.controller.abort(); this.onclose?.(new Event('close')); }
}
window.WebSocket = PreviewSocket as unknown as typeof WebSocket;

function panel() {
  const style = document.createElement('style');
  style.textContent = `.preview-api-toggle{position:fixed;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(92px + env(safe-area-inset-bottom,0px));z-index:50;border:1px solid var(--line);background:var(--paper);color:var(--accent);border-radius:999px;padding:9px 14px;font-size:12px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.12)}
.preview-api{position:fixed;inset:auto 0 0 0;z-index:60;max-height:85vh;overflow:auto;background:var(--paper);color:var(--ink);border-top:1px solid var(--line);border-radius:18px 18px 0 0;padding:20px max(16px,env(safe-area-inset-right,0px)) calc(20px + env(safe-area-inset-bottom,0px)) max(16px,env(safe-area-inset-left,0px));box-shadow:0 -6px 24px rgba(0,0,0,.15);max-width:560px;margin:0 auto}
.preview-api h2{font-size:16px;font-weight:600;margin:0 0 6px}.preview-api p{font-size:12px;color:var(--muted);margin:0 0 12px;line-height:1.6}
.preview-api label{display:block;font-size:13px;margin-top:12px}.preview-api input,.preview-api select{display:block;width:100%;box-sizing:border-box;margin-top:6px;min-height:42px;border:1px solid var(--line);border-radius:10px;background:var(--page);color:var(--ink);padding:0 10px;font:inherit}
.preview-api .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}.preview-api button{min-height:40px;border-radius:10px;padding:0 14px;border:1px solid var(--line);background:var(--page);color:var(--ink);font-weight:600}
.preview-api button.primary{background:var(--accent);color:var(--paper);border-color:var(--accent)}.preview-api .status{margin-top:12px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}`;
  document.head.append(style);
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'preview-api-toggle'; toggle.textContent = '测试 API';
  const sheet = document.createElement('section');
  sheet.className = 'preview-api'; sheet.hidden = true; sheet.setAttribute('aria-label', '测试 API');
  sheet.innerHTML = `<h2>测试 API</h2><p>预览版直接用这里填的 OpenAI 兼容接口回复，不加任何提示词。密钥只留在这个标签页，关掉就清空。</p>
<label for="preview-api-base">接口地址</label><input id="preview-api-base" type="url" placeholder="https://接口地址" autocomplete="off" spellcheck="false">
<label for="preview-api-key">API Key</label><input id="preview-api-key" type="password" autocomplete="off" spellcheck="false">
<label for="preview-api-model">模型</label><input id="preview-api-model" list="preview-api-models" autocomplete="off" spellcheck="false"><datalist id="preview-api-models"></datalist>
<div class="row"><button type="button" data-action="models">读取模型列表</button><button type="button" class="primary" data-action="save">保存</button><button type="button" data-action="close">收起</button></div><div class="status" role="status"></div>`;
  document.body.append(toggle, sheet);
  const field = (id: string) => sheet.querySelector<HTMLInputElement>('#' + id)!;
  const status = sheet.querySelector<HTMLDivElement>('.status')!;
  const fill = () => {
    field('preview-api-base').value = config.baseUrl; field('preview-api-key').value = config.apiKey; field('preview-api-model').value = config.model;
    sheet.querySelector('datalist')!.innerHTML = '';
    for (const model of config.models) { const option = document.createElement('option'); option.value = model; sheet.querySelector('datalist')!.append(option); }
  };
  const current = (): ApiConfig => ({ baseUrl: field('preview-api-base').value.trim(), apiKey: field('preview-api-key').value.trim(), model: field('preview-api-model').value.trim(), models: config.models });
  toggle.onclick = () => { fill(); status.textContent = ''; sheet.hidden = false; toggle.hidden = true; };
  sheet.onclick = async (event) => {
    const action = (event.target as HTMLElement).dataset?.action;
    if (action === 'close') { sheet.hidden = true; toggle.hidden = false; }
    if (action === 'save') { writeConfig(current()); status.textContent = config.model ? '已保存。回到对话发一条消息试试。' : '已保存。还需要填写模型。'; }
    if (action === 'models') {
      writeConfig(current());
      status.textContent = '正在读取…';
      try {
        const response = await realFetch(endpoint('/models'), { headers: { Authorization: 'Bearer ' + config.apiKey } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const models = ((await response.json()).data || []).map((item: { id?: unknown }) => item.id).filter((id: unknown): id is string => typeof id === 'string').sort();
        writeConfig({ ...config, models, model: config.model || models[0] || '' });
        fill();
        status.textContent = `读到 ${models.length} 个模型，对话里点模型按钮也能切换。`;
      } catch (error) {
        status.textContent = error instanceof TypeError ? '连不上接口：地址不对，或接口不允许网页直接访问（跨域）。' : '读取失败：' + (error instanceof Error ? error.message : '未知错误');
      }
    }
  };
}

export async function preparePreview() {
  const { profiles, activeProfileId } = await loadProfiles();
  const profile = profiles.find((item) => item.id === activeProfileId)!;
  await saveProfile(profile, { chatKey: 'preview' });
  panel();
}
