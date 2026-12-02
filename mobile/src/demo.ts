// Preview build only (VITE_DEMO=1): answers the core API in the browser with sample
// data, so the interface can be looked at without a server. Never part of the app.
import { loadProfiles, saveProfile } from './lib/profiles';

type Row = { id: number; sender_id: string; content: { type: string; message: { type: string; text: string }[] } };
const now = () => new Date().toISOString();
const sessions = new Map<string, { title: string; updated: string; history: Row[] }>();
let nextId = 1;
const row = (role: 'user' | 'bot', text: string): Row => ({ id: nextId++, sender_id: role, content: { type: role === 'user' ? 'user' : 'bot', message: [{ type: 'plain', text }] } });
sessions.set('demo-1', { title: '示例对话', updated: now(), history: [
  row('user', '今天有点累，想随便聊聊。'),
  row('bot', '好呀，慢慢说。今天是哪件事最耗力气？\n\n- 如果想吐槽，我听着\n- 如果想理一理，我们一条一条来'),
] });

function ok(data: unknown) { return new Response(JSON.stringify({ status: 'ok', data }), { headers: { 'Content-Type': 'application/json' } }); }
function sessionRow(id: string) { const item = sessions.get(id)!; return { session_id: id, display_name: item.title, updated_at: item.updated, platform_id: 'webchat', creator: 'preview' }; }

function answer(path: string, method: string): Response {
  const [route] = path.split('?');
  if (route === '/tillith/profile') return ok({ app: 'Tillith', username: 'preview' });
  if (route === '/chat/sessions') return ok({ sessions: [...sessions.keys()].map(sessionRow), total: sessions.size });
  if (route === '/chat/sessions/new') { const id = 'demo-' + (sessions.size + 1); sessions.set(id, { title: '新的对话', updated: now(), history: [] }); return ok(sessionRow(id)); }
  const session = route.match(/^\/chat\/sessions\/([^/]+)$/);
  if (session && sessions.has(decodeURIComponent(session[1]))) {
    const id = decodeURIComponent(session[1]);
    return ok(method === 'GET' ? { session: sessionRow(id), history: sessions.get(id)!.history, has_more: false, active_runs: [] } : {});
  }
  if (route === '/tillith/session-meta') return ok(method === 'GET' ? { items: [], has_more: false } : {});
  if (route === '/tillith/chat-options') return ok({ configs: [{ id: 'default', name: '默认配置' }], providers: [{ id: 'preview', name: '示例模型', model: 'preview' }], default_config_id: 'default' });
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
  if (index < 0) return realFetch(input, init);
  await new Promise((done) => setTimeout(done, 120));
  return answer(url.pathname.slice(index + 7) + url.search, (init?.method || 'GET').toUpperCase());
};

const replies = ['收到。我在这儿，你慢慢说。', '嗯，听起来真的不容易。要不要先歇一会儿，喝口水？', '这是预览页面，回复是示例文字；连上自己的核心后，就会是真正的对话。'];
class PreviewSocket extends EventTarget {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  constructor(_url: string | URL) { super(); setTimeout(() => { this.readyState = 1; this.onopen?.(new Event('open')); }, 50); }
  private emit(value: unknown) { if (this.readyState === 1) this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(value) })); }
  send(data: string) {
    const command = JSON.parse(data);
    if (command.t === 'auth') { this.emit({ type: 'auth_ok' }); return; }
    if (command.t !== 'send') { this.emit({ type: 'end' }); return; }
    const session = sessions.get(command.session_id);
    const text = command.message?.find((part: { type: string }) => part.type === 'plain')?.text || '';
    const user = row('user', text);
    session?.history.push(user);
    this.emit({ type: 'user_message_saved', data: { id: user.id } });
    this.emit({ type: 'run_started', data: { run_id: 'preview-' + user.id } });
    const reply = replies[(user.id >> 1) % replies.length];
    let sent = 0;
    const timer = setInterval(() => {
      if (sent < reply.length) { this.emit({ type: 'plain', chain_type: 'text', data: reply.slice(sent, sent + 3) }); sent += 3; return; }
      clearInterval(timer);
      const bot = row('bot', reply);
      session?.history.push(bot);
      if (session) session.updated = now();
      this.emit({ type: 'message_saved', data: { id: bot.id } });
      this.emit({ type: 'end' });
    }, 45);
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.(new Event('close')); }
}
window.WebSocket = PreviewSocket as unknown as typeof WebSocket;

export async function preparePreview() {
  const { profiles, activeProfileId } = await loadProfiles();
  const profile = profiles.find((item) => item.id === activeProfileId)!;
  await saveProfile(profile, { chatKey: 'preview' });
}
