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

// Let truly fatal errors crash so a supervisor (pm2 / Docker / systemd) restarts us
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

// ---------------------------------------------------------------------------
// 1. Discord bot client
// ---------------------------------------------------------------------------
const discordClient = new Client({
  intents: [GatewayIntentBits.Guilds],
});

let alertChannel = null;

discordClient.on(Events.Error, (err) => {
  console.error('Discord client error:', err);
});

async function getChannel() {
  if (alertChannel) return alertChannel;
  try {
    alertChannel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
    console.log(`Routing rain pings to #${alertChannel.name}`);
  } catch (err) {
    console.error('Channel fetch failed:', err.message);
  }
  return alertChannel;
}

discordClient.once(Events.ClientReady, async (readyClient) => {
  console.log(`Discord bot logged in as ${readyClient.user.tag}`);
  await getChannel();
});

async function notify(message) {
  console.log(message);
  const channel = await getChannel();
  if (!channel) return;

  try {
    await channel.send(message);
  } catch (err) {
    console.error('Failed to send Discord message:', err.message);
  }
}

// ---------------------------------------------------------------------------
// 2. skinrave.gg WebSocket with infinite exponential backoff
// ---------------------------------------------------------------------------
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60000;
const STABLE_AFTER_MS = 30000; // connection must stay up this long to reset backoff
const WATCHDOG_INTERVAL_MS = 30000;
const RAIN_PING_COOLDOWN_MS = 60000;
const ERROR_ALERT_THRESHOLD = 10; // consecutive failures before alerting on Discord

let delay = BASE_DELAY_MS;
let latestTotal = null;
let socket = null;
let reconnectTimer = null;
let stableTimer = null;
let isShuttingDown = false;
let lastRainPing = 0;
let consecutiveFailures = 0;
let failureAlertSent = false;

function scheduleReconnect(reasonLabel) {
  if (isShuttingDown || reconnectTimer) return;

  consecutiveFailures++;
  if (consecutiveFailures >= ERROR_ALERT_THRESHOLD && !failureAlertSent) {
    failureAlertSent = true;
    notify(
      `⚠️ Rain bot has failed to connect ${consecutiveFailures} times in a row. ` +
        `Session cookies may have expired.`
    );
  }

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

  clearTimeout(stableTimer);

  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
  }

  socket = io(WS_URL, {
    path: '/ws/',
    transports: ['websocket'],
    reconnection: false, // handled manually for explicit exponential backoff
    extraHeaders: {
      Cookie: COOKIES,
      Origin: 'https://skinrave.gg',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 OPR/140.0.0.0',
    },
  });

  socket.on('connect', () => {
    console.log('WebSocket connected');
    consecutiveFailures = 0;
    failureAlertSent = false;

    socket.emit('WS_SUBSCRIBE', {
      room: 'RAIN',
      modifiers: [],
      currencyType: 'TOKEN',
    });

    // Only reset backoff if the connection actually stays up
    clearTimeout(stableTimer);
    stableTimer = setTimeout(() => {
      delay = BASE_DELAY_MS;
    }, STABLE_AFTER_MS);
  });

  socket.on('disconnect', (reason) => {
    clearTimeout(stableTimer);
    console.log('WebSocket disconnected:', reason);
    scheduleReconnect('closed');
  });

  socket.on('connect_error', (e) => {
    clearTimeout(stableTimer);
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

    // Dedupe in case the server re-emits the open event
    if (Date.now() - lastRainPing < RAIN_PING_COOLDOWN_MS) return;
    lastRainPing = Date.now();

    notify(`${RAIN_ROLE_MENTION} **RAIN STARTED!**`);
  });
}

// Watchdog: revive the socket if it's down with no retry pending
const watchdog = setInterval(() => {
  if (isShuttingDown) return;
  if ((!socket || !socket.connected) && !reconnectTimer) {
    console.warn('Watchdog: socket down with no retry scheduled, reconnecting');
    connect();
  }
}, WATCHDOG_INTERVAL_MS);

// ---------------------------------------------------------------------------
// 3. Graceful shutdown (SIGINT for local, SIGTERM for Docker/systemd/hosts)
// ---------------------------------------------------------------------------
function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;

  clearInterval(watchdog);
  clearTimeout(reconnectTimer);
  clearTimeout(stableTimer);
  if (socket) socket.disconnect();
  discordClient.destroy();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ---------------------------------------------------------------------------
// 4. Start
// ---------------------------------------------------------------------------
connect();
discordClient.login(DISCORD_BOT_TOKEN).catch((err) => {
  console.error('Discord login failed:', err.message);
  process.exit(1); // supervisor will restart and retry
});
