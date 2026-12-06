require('dotenv').config();
const { io } = require('socket.io-client');
const { Client, Events, GatewayIntentBits } = require('discord.js');

const COOKIES = process.env.SESSION_COOKIES;
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const DISCORD_CHANNEL_ID = process.env.DISCORD_CHANNEL_ID;
const RAIN_ROLE_MENTION = '<@&1579156459407810640>';

if (!COOKIES || !DISCORD_BOT_TOKEN || !DISCORD_CHANNEL_ID) {
  console.error('Missing required env vars: SESSION_COOKIES, DISCORD_BOT_TOKEN, or DISCORD_CHANNEL_ID');
  process.exit(1);
}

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

// 2. Connect to skinrave.gg WebSocket
const socket = io('https://ws.skinrave.gg/ws', {
  path: '/ws/',
  transports: ['websocket'],
  extraHeaders: {
    Cookie: COOKIES,
    Origin: 'https://skinrave.gg',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 OPR/140.0.0.0',
  },
  // Retry forever with exponential backoff (1s -> 60s)
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 60000,
  randomizationFactor: 0.5,
});

let manualDelay = 1000;

let latestTotal = null;

socket.on('connect', () => {
  manualDelay = 1000;
  console.log('WebSocket connected');
  socket.emit('WS_SUBSCRIBE', {
    room: 'RAIN',
    modifiers: [],
    currencyType: 'TOKEN',
  });
});

socket.on('disconnect', (reason) => {
  console.log('WebSocket disconnected:', reason);
  // socket.io does not auto-reconnect when the server closes the connection
  // (or the client was told to disconnect), so retry manually, forever.
  if (reason === 'io server disconnect') {
    console.log(`retrying in ${manualDelay / 1000}s`);
    setTimeout(() => socket.connect(), manualDelay);
    manualDelay = Math.min(manualDelay * 2, 60000);
  }
});

socket.on('connect_error', (e) => {
  console.log('WebSocket error:', e.message);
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

async function loginDiscord(delay = 1000) {
  try {
    await discordClient.login(DISCORD_BOT_TOKEN);
  } catch (err) {
    console.error(`Discord login failed: ${err.message}; retrying in ${delay / 1000}s`);
    setTimeout(() => loginDiscord(Math.min(delay * 2, 60000)), delay);
  }
}

loginDiscord();

process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));
