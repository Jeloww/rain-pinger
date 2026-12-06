require('dotenv').config();
const { io } = require('socket.io-client');
const { Client, Events, GatewayIntentBits } = require('discord.js');

const COOKIES = process.env.SESSION_COOKIES;
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const DISCORD_CHANNEL_ID = process.env.DISCORD_CHANNEL_ID;
const WS_URL = process.env.WS_URL || 'https://ws.skinrave.gg/ws';
const RAIN_ROLE_MENTION = '<@&1579156459407810640>';

if (!COOKIES || !DISCORD_BOT_TOKEN || !DISCORD_CHANNEL_ID) {
  console.error('Missing required env vars: SESSION_COOKIES, DISCORD_BOT_TOKEN, or DISCORD_CHANNEL_ID');
  process.exit(1);
}

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

// 1. Set up Discord bot client
const discordClient = new Client({
  intents: [GatewayIntentBits.Guilds],
});

let alertChannel = null;

discordClient.once(Events.ClientReady, async (readyClient) => {
  console.log(`Discord bot logged in as ${readyClient.user.tag}`);
  try {
    alertChannel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
    console.log(`Routing rain pings to #${alertChannel.name}`);
  } catch (err) {
    console.error('Failed to fetch Discord channel:', err.message);
  }
});

async function notify(message) {
  console.log(message);
  if (!alertChannel) return;

  try {
    await alertChannel.send(message);
  } catch (err) {
    console.error('Failed to send Discord message:', err.message);
  }
}

// 2. Connect to skinrave.gg WebSocket with infinite exponential backoff
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60000;

let delay = BASE_DELAY_MS;
let latestTotal = null;
let socket = null;
let reconnectTimer = null;
let isShuttingDown = false;

function scheduleReconnect(reasonLabel) {
  if (isShuttingDown || reconnectTimer) return;

  const waitSeconds = delay / 1000;
  console.log(`${reasonLabel}, retrying in ${waitSeconds}s`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);

  delay = Math.min(delay * 2, MAX_DELAY_MS);
}

function connect() {
  if (isShuttingDown) return;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }

  socket = io(WS_URL, {
    path: '/ws/',
    transports: ['websocket'],
    reconnection: false, // Handled manually below for explicit exponential backoff logging
    extraHeaders: {
      Cookie: COOKIES,
      Origin: 'https://skinrave.gg',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 OPR/140.0.0.0',
    },
  });

  socket.on('connect', () => {
    delay = BASE_DELAY_MS;
    console.log('WebSocket connected');
    socket.emit('WS_SUBSCRIBE', {
      room: 'RAIN',
      modifiers: [],
      currencyType: 'TOKEN',
    });
  });

  socket.on('disconnect', (reason) => {
    console.log('WebSocket disconnected:', reason);
    scheduleReconnect('closed');
  });

  socket.on('connect_error', (e) => {
    console.error('error:', e.message);
    scheduleReconnect('connect_error');
  });

  socket.on('DOMAIN_RAIN_UPDATE_EVENT', (data) => {
    if (typeof data?.totalAmount === 'number') {
      latestTotal = data.totalAmount;
    }
  });

  socket.on('DOMAIN_RAIN_OPEN_EVENT', () => {
    latestTotal = null;
    notify(`${RAIN_ROLE_MENTION} **RAIN STARTED!**`);
  });
}

process.on('SIGINT', () => {
  isShuttingDown = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (socket) socket.disconnect();
  discordClient.destroy();
  process.exit(0);
});

connect();
discordClient.login(DISCORD_BOT_TOKEN);
