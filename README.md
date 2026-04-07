# 🤖 Kimi Agente WhatsApp

Agente de suporte ao cliente via WhatsApp com IA — **ativação manual START/STOP**.

> Substitui você no atendimento apenas quando você ativa. Quando voltar, clique em STOP e reassume o controle.

---

## ✨ Funcionalidades

- 🟢 **Botão START/STOP** — ativa e desativa o agente a qualquer momento
- 🤖 **IA com Groq** — respostas automáticas via LLaMA 3.3 70b (gratuito)
- 📱 **WhatsApp nativo** — conecta como dispositivo vinculado via QR Code
- 📚 **Base de conhecimento** — cadastre FAQs pelo dashboard
- 💬 **Contexto por contato** — o agente lembra o histórico de cada conversa
- 📲 **Controle pelo Telegram** — `/ativar`, `/parar`, `/status` e **Chat livre com Kimi**
- ⌨️ **Controle pelo WhatsApp** — `!ativar` e `!parar` do seu próprio número
- ⚙️ **Config via dashboard** — configure chaves de API sem editar arquivos
- 🎯 **Skills de IA** — `/resumir`, `/email`, `/tarefa` disponíveis
- 🔐 **Acesso Restrito** — Interface protegida por login e senha
- 🧠 **Chat Interno** — Converse diretamente com o Kimi no dashboard para orientações

---

## 🚀 Deploy na VPS

### 1. Clone o repositório

```bash
git clone https://github.com/SEU_USUARIO/kimi-agente-whatsapp.git
cd kimi-agente-whatsapp
```

### 2. Configure o arquivo `.env` (Opcional)

```bash
cp .env.example .env
```

> **Dica:** Você pode configurar tudo diretamente pela interface web após o primeiro acesso.

### 3. Suba o container

```bash
docker compose up -d
```

### 4. Acesse o dashboard

```
http://IP_DA_SUA_VPS:3013
```

**Credenciais Padrão:**
- **Usuário:** `admin`
- **Senha:** `@robo`

### 5. Configure sua chave Groq

Clique no ícone **⚙️** no canto superior direito e insira:
- **Chave Groq** → [console.groq.com](https://console.groq.com) (gratuito)
- **Token Telegram** → opcional, para controle e chat pelo celular
- **Chat ID Telegram** → ID do seu chat para receber notificações

### 6. Escaneie o QR Code

Um QR Code aparecerá na tela. Escaneie pelo WhatsApp:
> **3 pontos → Dispositivos conectados → Conectar dispositivo**

### 7. Pronto! Use o botão START quando precisar se ausentar.

---

## 📁 Estrutura

```
kimi-agente-whatsapp/
├── server.js            # Servidor principal (Express + WhatsApp + Groq)
├── package.json         # Dependências
├── Dockerfile           # Container com Chromium/Puppeteer
├── docker-compose.yml   # Deploy na VPS (Porta 3013)
├── knowledge.json       # Base de conhecimento padrão
├── .env.example         # Modelo de variáveis de ambiente
├── .gitignore
└── public/
    ├── index.html       # Dashboard principal
    └── login.html       # Tela de acesso
```

---

## ⚙️ Variáveis de Ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `GROQ_API_KEY` | ✅ Sim | Chave da API Groq (gratuita) |
| `TELEGRAM_BOT_TOKEN` | ⬜ Opcional | Token do bot Telegram |
| `TELEGRAM_CHAT_ID` | ⬜ Opcional | Seu Chat ID para notificações |
| `DASHBOARD_USER` | ⬜ Opcional | Usuário do dashboard (padrão: admin) |
| `DASHBOARD_PASS` | ⬜ Opcional | Senha do dashboard (padrão: @robo) |

---

## 🎮 Modos de Controle

| Método | Comando | Descrição |
|---|---|---|
| **Dashboard web** | Botão START/STOP | Visual, acessível pelo browser |
| **Seu WhatsApp** | `!ativar` / `!parar` | Pelo próprio número |
| **Telegram** | `/ativar` / `/parar` | Via bot no celular |
| **Telegram Chat** | *Texto livre* | Converse com o Kimi a qualquer momento |

---

## 📚 Skills disponíveis (no WhatsApp)

Os clientes podem usar comandos especiais durante o atendimento:

| Comando | Função |
|---|---|
| `/resumir [texto]` | Resume um texto longo |
| `/email [assunto]` | Rascunha um e-mail profissional |
| `/tarefa [descrição]` | Organiza e planeja uma tarefa |

---

## 🛠️ Comandos úteis

```bash
# Ver logs em tempo real
docker compose logs -f

# Reiniciar
docker compose restart

# Parar
docker compose down

# Atualizar (mantendo dados)
git pull && docker compose up -d --build
```

---

## 📋 Pré-requisitos

- Docker `20.x+` e Docker Compose Plugin
- Porta `3013` liberada no firewall da VPS
- Conta Groq gratuita: [console.groq.com](https://console.groq.com)

---

## 🔗 Relacionados

- [Kimi Chat](https://github.com/SEU_USUARIO/kimi) — Assistente de IA via Web + Telegram
- [WhatsApp Scheduler PRO](https://github.com/SEU_USUARIO/whatsapp-scheduler) — Agendador de mensagens

---

_Powered by Groq + LLaMA 3.3 70b · Gratuito e sem limite diário generoso_
