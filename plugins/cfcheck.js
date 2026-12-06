import axios from 'axios';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function extraerUrl(text = '', quotedText = '') {
  const fuente = `${text || ''} ${quotedText || ''}`.trim();
  const match = fuente.match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  const limpia = match[0].replace(/[)\]>,.]+$/, '');
  try {
    const parsed = new URL(limpia);
    if (!/^https?:$/i.test(parsed.protocol)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function analizarCloudflare(headers = {}, status = 0, body = '') {
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) {
    h[String(k).toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
  }

  const señales = [];
  const server = h['server'] || '';
  const cfRay = h['cf-ray'] || '';
  const cfCache = h['cf-cache-status'] || '';
  const altSvc = h['alt-svc'] || '';
  const setCookie = h['set-cookie'] || '';

  if (/cloudflare/i.test(server)) señales.push(`Server: ${server}`);
  if (cfRay) señales.push(`CF-Ray: ${cfRay}`);
  if (cfCache) señales.push(`CF-Cache-Status: ${cfCache}`);
  if (/cloudflare/i.test(altSvc)) señales.push('Alt-Svc de Cloudflare');
  if (/__cf_bm|cf_clearance/i.test(setCookie)) señales.push('Cookie de Cloudflare');

  const tieneReto =
    /cf-browser-verification|challenge-platform|just a moment\.\.\.|checking your browser|ray id/i.test(body) ||
    ((status === 403 || status === 503) && Boolean(cfRay || /cloudflare/i.test(server)));

  return {
    detectado: señales.length > 0 || tieneReto,
    tieneReto,
    señales,
    server: server || 'No especificado',
    cfRay: cfRay || null
  };
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  const url = extraerUrl(text, m.quoted?.text || m.quoted?.caption || '');
  if (!url) {
    return m.reply(
      `⚠️ *Ingresa un enlace válido.*\n\n*Ejemplo:* ${usedPrefix + command} https://ejemplo.com`
    );
  }

  await m.react('🕒');

  try {
    let res;
    try {
      res = await axios.get(url, {
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 15000,
        maxRedirects: 5,
        validateStatus: () => true
      });
    } catch (err) {
      await m.react('✖️');
      return m.reply(`❌ No se pudo consultar el enlace:\n> *[Error: ${err.message}]*`);
    }

    const bodySnippet = typeof res.data === 'string'
      ? res.data.slice(0, 12000)
      : JSON.stringify(res.data || '').slice(0, 12000);

    const info = analizarCloudflare(res.headers, res.status, bodySnippet);
    const finalUrl = res.request?.res?.responseUrl || url;

    let msg = `☁️ *Verificador de Cloudflare*\n\n`;
    msg += `🔗 *URL:* ${finalUrl}\n`;
    msg += `📡 *Estado HTTP:* ${res.status}\n`;
    msg += `🖥️ *Server:* ${info.server}\n`;
    msg += `🛡️ *Cloudflare:* ${info.detectado ? 'Sí detectado' : 'No detectado'}\n`;
    if (info.detectado) {
      msg += `🚧 *Reto / Bloqueo:* ${info.tieneReto ? 'Posible reto o bloqueo' : 'No evidente'}\n`;
      if (info.cfRay) msg += `🆔 *CF-Ray:* \`${info.cfRay}\`\n`;
      if (info.señales.length) msg += `📌 *Señales:* ${info.señales.join(' • ')}\n`;
    }

    await m.react('✔️');
    return conn.sendMessage(m.chat, { text: msg }, { quoted: m });
  } catch (err) {
    console.error('Error en cfcheck:', err);
    await m.react('✖️');
    return m.reply(`❌ Ocurrió un error al verificar el enlace:\n> *[Error: ${err.message}]*`);
  }
};

handler.help = ['cfcheck'];
handler.tags = ['tools'];
handler.command = ['cfcheck', 'cloudflare'];

export default handler;
