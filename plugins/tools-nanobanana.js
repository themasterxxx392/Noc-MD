import axios from 'axios';

async function uploadTempImage(buffer, mimetype = 'image/jpeg') {
  const ext = mimetype.includes('png') ? 'png' : mimetype.includes('webp') ? 'webp' : 'jpg';
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', new Blob([buffer], { type: mimetype }), `image.${ext}`);

  const res = await fetch('https://catbox.moe/user/api.php', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    throw new Error(`Upload HTTP ${res.status}`);
  }

  const url = (await res.text()).trim();
  if (!url.startsWith('http')) {
    throw new Error('No se obtuvo URL pública de la imagen');
  }
  return url;
}

const handler = async (m, { conn, args, usedPrefix, command }) => {
  const prompt = args.join(' ').trim();
  const q = m.quoted && /image\/(png|jpe?g|webp)/i.test((m.quoted.msg || m.quoted).mimetype || '')
    ? m.quoted
    : /image\/(png|jpe?g|webp)/i.test((m.msg || m).mimetype || '')
      ? m
      : null;

  if (!prompt) {
    await m.react?.('✖️');
    return m.reply(`Usa:\n${usedPrefix}${command} <prompt>\nResponde a una imagen para editarla.`);
  }

  const base = global.info?.evogb?.replace(/\/+$/, '');
  const key = global.info?.evogbkey;

  if (!base || !key) {
    await m.react?.('✖️');
    return m.reply('Falta configurar global.info.evogb o global.info.evogbkey.');
  }

  await m.react?.('🕒');

  try {
    const params = { key, prompt };

    if (q) {
      const mime = (q.msg || q).mimetype || 'image/jpeg';
      const media = await q.download?.();
      if (!media) {
        throw new Error('No se pudo descargar la imagen citada');
      }

      const uploadedUrl = await uploadTempImage(media, mime);
      params.method = 'url';
      params.url = uploadedUrl;
    }

    const { data } = await axios.get(`${base}/ai/nanobanana`, {
      params,
      headers: { 'User-Agent': 'Mozilla/5.0' },
      timeout: 45000,
    });

    const resultUrl = data?.data?.url || data?.url || data?.result?.url;
    if (!resultUrl) {
      throw new Error('La API no devolvió URL de imagen');
    }

    await conn.sendMessage(
      m.chat,
      { image: { url: resultUrl } },
      { quoted: m }
    );

    await m.react?.('✔️');
  } catch (err) {
    console.error('Error en nanobanana:', err);
    await m.react?.('✖️');
    await m.reply(`Error: ${err.message}`);
  }
};

handler.help = ['nanobanana <prompt>'];
handler.tag = ['ai'];
handler.command = ['nanobanana'];

export default handler;
