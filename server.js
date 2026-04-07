require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
app.use(express.json());

// ─── Auth: Sessões em memória ─────────────────────────────────────────
const AUTH_USER = process.env.DASHBOARD_USER || 'admin';
const AUTH_PASS = process.env.DASHBOARD_PASS || '@robo';
const activeSessions = new Set();

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  header.split(';').forEach(c => {
    const [k, ...v] = c.trim().split('=');
    cookies[k.trim()] = decodeURIComponent(v.join('='));
  });
  return cookies;
}

function authMiddleware(req, res, next) {
  const pub = ['/login', '/api/login'];
  if (pub.includes(req.path)) return next();
  const token = parseCookies(req.headers.cookie)?.session;
  if (token && activeSessions.has(token)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Nao autorizado' });
  return res.redirect('/login');
}

app.use(authMiddleware);
app.use(express.static(path.join(__dirname, 'public')));

// ─── Carregar chaves salvas anteriormente (data/keys.json) ────────────────────
function loadSavedKeys() {
  try {
    const keysPath = path.join(__dirname, 'data', 'keys.json');
    if (fs.existsSync(keysPath) && fs.statSync(keysPath).isFile()) {
      const keys = JSON.parse(fs.readFileSync(keysPath, 'utf8'));
      if (keys.GROQ_API_KEY)       process.env.GROQ_API_KEY       = keys.GROQ_API_KEY;
      if (keys.TELEGRAM_BOT_TOKEN) process.env.TELEGRAM_BOT_TOKEN = keys.TELEGRAM_BOT_TOKEN;
      if (keys.TELEGRAM_CHAT_ID)   process.env.TELEGRAM_CHAT_ID   = keys.TELEGRAM_CHAT_ID;
      console.log('[Config] ✅ Chaves carregadas de data/keys.json');
    }
  } catch (e) {
    console.error('[Config] Erro ao carregar chaves:', e.message);
  }
}
loadSavedKeys();

// ─── Estado Global ────────────────────────────────────────────────────────────
let AGENTE_ATIVO = false;
let WA_STATUS = 'disconnected';
let QR_CODE_DATA = null;
const conversations = {};
const atendimentos = [];
const errorLog = [];   // log interno de erros para debug

function logError(context, err) {
  const entry = { ts: new Date().toISOString(), context, msg: err?.message || String(err) };
  console.error(`[ERRO][${context}]`, entry.msg);
  errorLog.unshift(entry);
  if (errorLog.length > 50) errorLog.pop();
}

// ─── Base de Conhecimento ─────────────────────────────────────────────────────
// Salvo em /data/ para persistência via volume Docker
const DATA_DIR = path.join(__dirname, 'data');
const KNOWLEDGE_PATH = path.join(DATA_DIR, 'knowledge.json');
const KNOWLEDGE_DEFAULT_PATH = path.join(__dirname, 'knowledge.json'); // fallback

// Garante que a pasta /data existe
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}

function loadKnowledge() {
  try {
    // Tenta carregar de /data/ (persistente)
    if (fs.existsSync(KNOWLEDGE_PATH) && fs.statSync(KNOWLEDGE_PATH).isFile()) {
      const raw = fs.readFileSync(KNOWLEDGE_PATH, 'utf8');
      return JSON.parse(raw);
    }
    // Fallback: carrega do arquivo padrão do repositório e copia para /data/
    if (fs.existsSync(KNOWLEDGE_DEFAULT_PATH) && fs.statSync(KNOWLEDGE_DEFAULT_PATH).isFile()) {
      const raw = fs.readFileSync(KNOWLEDGE_DEFAULT_PATH, 'utf8');
      const data = JSON.parse(raw);
      try { fs.writeFileSync(KNOWLEDGE_PATH, JSON.stringify(data, null, 2)); } catch (_) {}
      return data;
    }
  } catch (e) {
    logError('loadKnowledge', e);
  }
  // Retorna padrão se algo falhar
  return {
    agente_nome: 'Assistente',
    saudacao: 'Ola [NOME]! Como posso te ajudar hoje?',
    prompt_sistema: 'Voce e um assistente de suporte ao cliente. Responda de forma cordial e objetiva em portugues brasileiro.',
    faq: [],
    max_contexto: 10
  };
}

function saveKnowledge(data) {
  fs.writeFileSync(KNOWLEDGE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

// ─── Groq API ─────────────────────────────────────────────────────────────────
async function callGroq(messages) {
  const { default: fetch } = await import('node-fetch');
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages,
      temperature: 0.7,
      max_tokens: 512,
      stream: false
    })
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq ${res.status}: ${err}`);
  }
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// ─── Skills ───────────────────────────────────────────────────────────────────
const SKILLS = {
  resumir: (t) => `Resuma o seguinte texto em bullet points claros:\n\n${t}`,
  email:   (t) => `Redija um e-mail profissional em portugues sobre: ${t}`,
  tarefa:  (t) => `Organize e planeje a seguinte tarefa de forma detalhada: ${t}`
};

// ─── Telegram ─────────────────────────────────────────────────────────────────
let telegramBot = null;

function startTelegramBot() {
  if (!process.env.TELEGRAM_BOT_TOKEN) return null;
  try {
    const TelegramBot = require('node-telegram-bot-api');
    if (telegramBot) { try { telegramBot.stopPolling(); } catch (e) {} }
    const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });

    bot.onText(/\/start/, (msg) => {
      bot.sendMessage(msg.chat.id,
        `🤖 *Kimi Agente WhatsApp*\n\n` +
        `/ativar — Ativa o suporte\n` +
        `/parar — Desativa o suporte\n` +
        `/status — Status atual`,
        { parse_mode: 'Markdown' }
      );
    });

    bot.onText(/\/ativar/, (msg) => {
      if (WA_STATUS !== 'ready') {
        return bot.sendMessage(msg.chat.id, '⚠️ WhatsApp ainda nao esta conectado.');
      }
      AGENTE_ATIVO = true;
      bot.sendMessage(msg.chat.id, '✅ Agente ativado! Respondendo no WhatsApp.');
    });

    bot.onText(/\/parar/, (msg) => {
      AGENTE_ATIVO = false;
      bot.sendMessage(msg.chat.id, '🔴 Agente desativado. Voce esta no controle.');
    });

    bot.onText(/\/status/, (msg) => {
      const ag = AGENTE_ATIVO ? '🟢 ATIVO' : '🔴 INATIVO';
      const wa = WA_STATUS === 'ready' ? '✅ Conectado' : `⚠️ ${WA_STATUS}`;
      bot.sendMessage(msg.chat.id, `Agente: ${ag}\nWhatsApp: ${wa}`);
    });

    bot.on('polling_error', (err) => logError('Telegram/polling', err));

    // ── Chat livre com Kimi via Telegram ──
    const tgChats = {}; // histórico por chat_id
    bot.on('message', async (msg) => {
      if (!msg.text || msg.text.startsWith('/')) return;
      const chatId = msg.chat.id;
      if (!process.env.GROQ_API_KEY) {
        return bot.sendMessage(chatId, '⚠️ GROQ_API_KEY não configurada.');
      }
      const knowledge = loadKnowledge();
      const sid = `tg_${chatId}`;
      if (!tgChats[sid]) {
        tgChats[sid] = [{ role: 'system', content: knowledge.prompt_sistema ||
          'Voce e o Kimi, assistente de IA. Responda de forma clara e amigavel em portugues.' }];
      }
      tgChats[sid].push({ role: 'user', content: msg.text });
      // Limitar contexto
      if (tgChats[sid].length > 21) tgChats[sid] = [tgChats[sid][0], ...tgChats[sid].slice(-20)];
      try {
        bot.sendChatAction(chatId, 'typing');
        const reply = await callGroq(tgChats[sid]);
        tgChats[sid].push({ role: 'assistant', content: reply });
        bot.sendMessage(chatId, reply);
      } catch (e) {
        bot.sendMessage(chatId, '❌ Erro ao processar: ' + e.message);
      }
    });

    console.log('[Telegram] ✅ Bot iniciado!');
    return bot;
  } catch (err) {
    logError('Telegram/start', err);
    return null;
  }
}

function notifyTelegram(text) {
  if (!telegramBot || !process.env.TELEGRAM_CHAT_ID) return;
  telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, text, { parse_mode: 'Markdown' }).catch(() => {});
}

// ─── WhatsApp Client ──────────────────────────────────────────────────────────
let waClient = null;
let reconnectTimer = null;

function initWhatsApp() {
  try {
    const { Client, LocalAuth } = require('whatsapp-web.js');
    const qrcode = require('qrcode');

    waClient = new Client({
      authStrategy: new LocalAuth({ dataPath: path.join(__dirname, 'wa_session') }),
      puppeteer: {
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--disable-extensions'
        ]
      }
    });

    waClient.on('qr', async (qr) => {
      WA_STATUS = 'qr';
      QR_CODE_DATA = await qrcode.toDataURL(qr);
      console.log('[WhatsApp] QR Code gerado — escaneie no dashboard.');
    });

    waClient.on('authenticated', () => {
      WA_STATUS = 'connecting';
      QR_CODE_DATA = null;
      console.log('[WhatsApp] ✅ Autenticado!');
    });

    waClient.on('ready', () => {
      WA_STATUS = 'ready';
      QR_CODE_DATA = null;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      console.log('[WhatsApp] ✅ Conectado e pronto!');
      notifyTelegram('✅ *Kimi Agente* conectado ao WhatsApp!');
    });

    waClient.on('disconnected', (reason) => {
      WA_STATUS = 'disconnected';
      QR_CODE_DATA = null;
      // ⚠️ NÃO desativa o agente aqui — apenas loga e tenta reconectar
      console.log('[WhatsApp] Desconectado:', reason);
      // Tenta reconectar após 10 segundos
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          console.log('[WhatsApp] Tentando reconectar...');
          reconnectTimer = null;
          try { waClient.initialize(); } catch (e) { logError('WhatsApp/reconnect', e); }
        }, 10000);
      }
    });

    // ─── Handler principal de mensagens ──────────────────────────────────────
    waClient.on('message', async (msg) => {
      try {
        const body = msg.body?.trim();
        if (!body) return;

        // Ignora mensagens de grupos
        if (msg.from.endsWith('@g.us')) return;

        // Comandos de controle enviados do próprio número
        if (msg.fromMe) {
          if (body === '!ativar') {
            AGENTE_ATIVO = true;
            await waClient.sendMessage(msg.from, '✅ Agente ativado!');
          } else if (body === '!parar') {
            AGENTE_ATIVO = false;
            await waClient.sendMessage(msg.from, '🔴 Agente desativado.');
          } else if (body === '!status') {
            const st = AGENTE_ATIVO ? '🟢 ATIVO' : '🔴 INATIVO';
            await waClient.sendMessage(msg.from, `Status do agente: ${st}`);
          }
          return;
        }

        // Não processa se agente inativo
        if (!AGENTE_ATIVO) return;

        // Não processa sem chave da API
        if (!process.env.GROQ_API_KEY) {
          logError('message', new Error('GROQ_API_KEY nao configurada'));
          return;
        }

        const from = msg.from;
        const knowledge = loadKnowledge();
        let nome = 'Cliente';
        try {
          const contact = await msg.getContact();
          nome = contact.pushname || contact.name || contact.number || 'Cliente';
        } catch (_) {}

        // Inicializar contexto da conversa (primeira mensagem)
        if (!conversations[from]) {
          const faqText = (knowledge.faq || []).length > 0
            ? '\n\nFAQ:\n' + knowledge.faq.map(f => `P: ${f.pergunta}\nR: ${f.resposta}`).join('\n\n')
            : '';
          const systemPrompt = (knowledge.prompt_sistema || '').trim() ||
            'Voce e um assistente de suporte ao cliente. Responda de forma cordial em portugues brasileiro.';
          conversations[from] = [{ role: 'system', content: systemPrompt + faqText }];

          // Enviar saudação apenas se não estiver vazia
          const saudacaoBase = (knowledge.saudacao || '').trim();
          if (saudacaoBase) {
            const saudacao = saudacaoBase.replace('[NOME]', nome);
            await msg.reply(saudacao);
          }
        }

        // Verificar se é uma skill
        let userContent = body;
        for (const [skill, fn] of Object.entries(SKILLS)) {
          if (body.toLowerCase().startsWith(`/${skill} `)) {
            const input = body.slice(skill.length + 2).trim();
            if (input) { userContent = fn(input); break; }
          }
        }

        conversations[from].push({ role: 'user', content: userContent });

        // Limitar tamanho do contexto
        const maxCtx = ((knowledge.max_contexto || 10) * 2) + 1;
        if (conversations[from].length > maxCtx) {
          conversations[from] = [conversations[from][0], ...conversations[from].slice(-(maxCtx - 1))];
        }

        // Chamar Groq
        let reply = await callGroq(conversations[from]);
        conversations[from].push({ role: 'assistant', content: reply });
        
        let publicReply = reply;
        let internalLog = '';
        
        const internoMatch = reply.match(/(?:\[INTERNO\]|Interno:|INTERNO:)\s*(.*)/is);
        if (internoMatch) {
            internalLog = internoMatch[1].trim();
            publicReply = reply.replace(/(?:\[INTERNO\]|Interno:|INTERNO:)\s*.*/is, '').trim();
        } else if (reply.trim().toLowerCase().startsWith('rici,')) {
            // Fallback forte: se a IA esquecer de colocar "Interno:" e só cuspir a mensagem começando com "Rici,"
            internalLog = reply.trim();
            publicReply = ''; // Não manda isso pro cliente!
        }
        
        if (publicReply) {
          await msg.reply(publicReply);
        }

        // Registrar atendimento
        const numero = from.replace('@c.us', '');
        const log = { 
          timestamp: new Date().toISOString(), 
          contact: numero, 
          name: nome, 
          message: body, 
          reply: publicReply || '🔇 (Apenas aviso interno/Ignorado)'
        };
        atendimentos.unshift(log);
        if (atendimentos.length > 100) atendimentos.pop();

        // Notificar Telegram
        let tgMsg = `💬 *${nome}* (${numero})\n> ${body}`;
        if (publicReply) {
          tgMsg += `\n\n🤖 ${publicReply.slice(0, 200)}${publicReply.length > 200 ? '...' : ''}`;
        }
        if (internalLog) {
          tgMsg += `\n\n🔔 *Aviso Interno:*\n${internalLog}`;
        }
        notifyTelegram(tgMsg);

      } catch (err) {
        logError('message/handler', err);
        try { await msg.reply('Desculpe, tive um problema. Tente novamente.'); } catch (_) {}
      }
    });

    waClient.initialize();
    console.log('[WhatsApp] Inicializando cliente...');
  } catch (err) {
    logError('WhatsApp/init', err);
  }
}

// ─── API Routes ───────────────────────────────────────────────────────────────

// Login
app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.post('/api/login', (req, res) => {
  const { user, pass } = req.body;
  if (user === AUTH_USER && pass === AUTH_PASS) {
    const token = crypto.randomBytes(32).toString('hex');
    activeSessions.add(token);
    res.setHeader('Set-Cookie', `session=${token}; Path=/; HttpOnly; Max-Age=86400; SameSite=Strict`);
    return res.json({ ok: true });
  }
  res.status(401).json({ error: 'Usuário ou senha incorretos.' });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie)?.session;
  if (token) activeSessions.delete(token);
  res.setHeader('Set-Cookie', 'session=; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// Chat interno do dashboard com o Kimi (independente do WhatsApp)
const dashChats = {};
app.post('/api/chat', async (req, res) => {
  const { message, reset } = req.body;
  if (!message?.trim()) return res.status(400).json({ error: 'Mensagem vazia.' });
  if (!process.env.GROQ_API_KEY) return res.status(400).json({ error: 'GROQ_API_KEY não configurada.' });

  const knowledge = loadKnowledge();
  if (reset || !dashChats.session) {
    dashChats.session = [{ role: 'system', content:
      (knowledge.prompt_sistema || 'Voce e o Kimi, assistente de IA.') +
      '\n\nVoce tambem pode orientar o administrador sobre como usar o sistema de suporte WhatsApp.'
    }];
  }
  dashChats.session.push({ role: 'user', content: message.trim() });
  if (dashChats.session.length > 21) {
    dashChats.session = [dashChats.session[0], ...dashChats.session.slice(-20)];
  }
  try {
    const reply = await callGroq(dashChats.session);
    dashChats.session.push({ role: 'assistant', content: reply });
    res.json({ reply });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/status', (req, res) => {
  res.json({
    agente: AGENTE_ATIVO,
    whatsapp: WA_STATUS,
    hasKey: !!(process.env.GROQ_API_KEY || '').trim(),
    hasBot: !!(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    qr: QR_CODE_DATA
  });
});

app.post('/api/toggle', (req, res) => {
  if (WA_STATUS !== 'ready') {
    return res.status(400).json({ error: 'WhatsApp nao esta conectado.' });
  }
  AGENTE_ATIVO = !AGENTE_ATIVO;
  notifyTelegram(AGENTE_ATIVO
    ? '🟢 *Agente ativado* via dashboard.'
    : '🔴 *Agente desativado* via dashboard.'
  );
  res.json({ agente: AGENTE_ATIVO });
});

app.get('/api/atendimentos', (req, res) => {
  res.json(atendimentos);
});

// Logs de erro (debug)
app.get('/api/logs', (req, res) => {
  res.json(errorLog);
});

// Teste do Groq
app.post('/api/test-groq', async (req, res) => {
  if (!process.env.GROQ_API_KEY) {
    return res.status(400).json({ ok: false, error: 'GROQ_API_KEY nao configurada' });
  }
  try {
    const reply = await callGroq([
      { role: 'system', content: 'Responda de forma curta.' },
      { role: 'user', content: 'Diga apenas: OK' }
    ]);
    res.json({ ok: true, reply });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/knowledge', (req, res) => {
  res.json(loadKnowledge());
});

app.post('/api/knowledge', (req, res) => {
  try {
    saveKnowledge(req.body);
    Object.keys(conversations).forEach(k => delete conversations[k]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/config', (req, res) => {
  res.json({
    hasKey: !!(process.env.GROQ_API_KEY || '').trim(),
    hasBot: !!(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    hasChatId: !!(process.env.TELEGRAM_CHAT_ID || '').trim()
  });
});

app.post('/api/config', (req, res) => {
  const { groqKey, tgToken, tgChatId } = req.body;
  const keysPath = path.join(DATA_DIR, 'keys.json');

  // Atualiza process.env
  if (groqKey?.trim())   process.env.GROQ_API_KEY       = groqKey.trim();
  if (tgToken?.trim())   process.env.TELEGRAM_BOT_TOKEN = tgToken.trim();
  if (tgChatId?.trim())  process.env.TELEGRAM_CHAT_ID   = tgChatId.trim();

  // Salva em data/keys.json (volume persistente)
  try {
    const existing = fs.existsSync(keysPath) ? JSON.parse(fs.readFileSync(keysPath, 'utf8')) : {};
    const updated = {
      ...existing,
      ...(groqKey?.trim()  ? { GROQ_API_KEY:       groqKey.trim()  } : {}),
      ...(tgToken?.trim()  ? { TELEGRAM_BOT_TOKEN: tgToken.trim()  } : {}),
      ...(tgChatId?.trim() ? { TELEGRAM_CHAT_ID:   tgChatId.trim() } : {})
    };
    fs.writeFileSync(keysPath, JSON.stringify(updated, null, 2), 'utf8');
  } catch (e) {
    logError('config/save', e);
  }

  if (tgToken?.trim()) telegramBot = startTelegramBot();

  res.json({ ok: true });
});

// ─── Iniciar ──────────────────────────────────────────────────────────────────
telegramBot = startTelegramBot();
initWhatsApp();

const PORT = process.env.PORT || 3013;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🤖 Kimi Agente WhatsApp — porta ${PORT}`);
  console.log(`📊 Dashboard: http://localhost:${PORT}\n`);
});
