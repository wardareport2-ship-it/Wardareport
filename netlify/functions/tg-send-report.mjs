import core from '../lib/telegram-report-core.cjs';

// Mini App -> private group picture report.
//   POST { initData, action:'img',  url }                  -> { ok, dataUrl }   (CORS-safe product photo for the canvas)
//   POST { initData, action:'send', image, caption }       -> { ok }            (sendPhoto to the saved private group)
// Every call carries Telegram's signed initData; only members of the saved group / invited users may use it.
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const MAX_PHOTO = 3 * 1024 * 1024;   // product photo proxied to the browser
const MAX_IMAGE = 6 * 1024 * 1024;   // rendered report picture sent to Telegram

function safePhotoUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const h = u.hostname.toLowerCase();
  // Block local / private targets (basic SSRF guard).
  if (h === 'localhost' || !h.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || h.endsWith('.local') || h.endsWith('.internal')) return null;
  return u;
}

async function proxyPhoto(rawUrl) {
  const u = safePhotoUrl(rawUrl);
  if (!u) return json(400, { ok: false, error: 'Rasm manzili noto‘g‘ri.' });
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { Accept: 'image/*' } });
  if (!r.ok) return json(502, { ok: false, error: 'Rasm yuklanmadi (' + r.status + ').' });
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|jpg|png|webp|gif)$/.test(type)) return json(415, { ok: false, error: 'Rasm formati qo‘llab-quvvatlanmaydi.' });
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_PHOTO) return json(413, { ok: false, error: 'Rasm juda katta.' });
  return json(200, { ok: true, dataUrl: `data:${type};base64,${buf.toString('base64')}` });
}

async function sendToGroup(imageDataUrl, caption, asFile) {
  const m = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/.exec(String(imageDataUrl || ''));
  if (!m) return json(400, { ok: false, error: 'Rasm noto‘g‘ri formatda.' });
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE) return json(413, { ok: false, error: 'Rasm hajmi mos emas.' });
  const token = core.getTelegramToken();
  const cfg = await core.getTelegramSettings().catch(() => null);
  const chatId = process.env.TELEGRAM_REPORT_CHAT_ID || (cfg && cfg.chatId) || process.env.TELEGRAM_CHAT_ID;
  if (!chatId) return json(503, { ok: false, error: 'Guruh saqlanmagan. Stock Book → Reports → Access Management da guruhni ulang.' });
  const form = new FormData();
  form.append('chat_id', String(chatId));
  // asFile: sendDocument keeps the full-resolution picture (sendPhoto would compress it).
  form.append(asFile ? 'document' : 'photo', new Blob([bytes], { type: 'image/' + (m[1] === 'png' ? 'png' : 'jpeg') }), 'hisobot.' + (m[1] === 'png' ? 'png' : 'jpg'));
  const text = String(caption || '').trim().slice(0, 1000);
  if (text) form.append('caption', text); // plain text: no parse_mode, so names can never inject formatting
  // The shared core helper blocks sendPhoto/sendDocument (Dashboard-only mode). This one explicit, login-protected
  // user action calls Telegram directly and sends nothing else.
  const r = await fetch(`https://api.telegram.org/bot${token}/${asFile ? 'sendDocument' : 'sendPhoto'}`, { method: 'POST', body: form, signal: AbortSignal.timeout(25000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error('Telegram: ' + (j.description || r.status));
  return json(200, { ok: true });
}

export default async function tgSendReport(request) {
  if (request.method !== 'POST') return json(405, { ok: false, error: 'POST only' });
  let body; try { body = await request.json(); } catch { return json(400, { ok: false, error: 'Bad request' }); }
  try {
    const user = core.verifyInitData(String(body.initData || ''));
    if (!user) return json(401, { ok: false, error: 'Telegram imzosi tasdiqlanmadi. Dashboardni bot ichidan oching.' });
    if (!(await core.isAuthorizedUser(user.id))) return json(403, { ok: false, error: 'Sizga ruxsat berilmagan.' });
    if (body.action === 'img') return await proxyPhoto(body.url);
    if (body.action === 'send') return await sendToGroup(body.image, body.caption, body.asFile === true);
    return json(400, { ok: false, error: 'Unknown action' });
  } catch (e) {
    console.error('tg-send-report failed:', e && e.stack || e);
    return json(500, { ok: false, error: String(e && e.message || 'Yuborib bo‘lmadi.').slice(0, 200) });
  }
}
